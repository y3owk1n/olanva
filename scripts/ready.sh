#!/bin/sh
# Whether this machine can run Olanva from source, said before anything starts and all at once.
#   scripts/ready.sh dev    what pnpm dev needs
#   scripts/ready.sh demos  the same for pnpm demos, which runs while pnpm dev does not
#   scripts/ready.sh test   what the tests need
cd "$(dirname "$0")/.."
wrong=''
bad() { wrong="$wrong
  - $1"; }

node_=$(node -v 2>/dev/null | sed 's/^v//')
case "${node_%%.*}" in
  '')
    if command -v node >/dev/null 2>&1; then
      bad "Node is here and doesn't start. It says: $(node -v 2>&1 | head -1)
      If that names libatomic, on Ubuntu or Debian: sudo apt install libatomic1"
    else
      bad "Node isn't here. Install version 26 or later: https://nodejs.org/en/download"
    fi
    ;;
  *) [ "${node_%%.*}" -ge 26 ] || bad "Node is $node_, and this needs 26 or later. With nvm: nvm install 26" ;;
esac
[ -d node_modules ] || bad "The packages aren't here yet. Run: pnpm install"

docker_=''
if ! command -v docker >/dev/null 2>&1; then
  bad "Docker isn't here. It runs the database: https://docs.docker.com/get-started/get-docker/"
elif ! docker compose version >/dev/null 2>&1; then
  bad "Docker Compose isn't here: https://docs.docker.com/compose/install/"
elif ! docker info >/dev/null 2>&1; then
  bad "Docker isn't running, or you may not use it. Start it. On Linux, see https://docs.docker.com/engine/install/linux-postinstall/"
else
  docker_=yes
fi

taken() { node -e "require('net').connect({ port: +process.argv[1], host: 'localhost', autoSelectFamily: true }).on('connect', () => process.exit(0)).on('error', () => process.exit(1))" "$1" 2>/dev/null; }
free() { # free <port> <what for>
  taken "$1" && bad "Port $1 is taken, and it is for $2. To see by what: lsof -i :$1"
}
# An installed Olanva has the same name in Docker, so starting from source would open its database.
other=''
if [ -n "$docker_" ]; then
  name=${COMPOSE_PROJECT_NAME:-olanva}
  other=$(docker ps -a --filter "label=com.docker.compose.project=$name" --format '{{.Label "com.docker.compose.project.config_files"}}' | grep -vxF "$PWD/compose.yaml" | head -1)
  [ -z "$other" ] || bad "Docker has another $name already, from $other. To leave its data alone, stop it and use a name of your own:
      docker compose -f $other stop
      export COMPOSE_PROJECT_NAME=olanva-source"
fi
if [ -n "$node_" ] && [ -n "$docker_" ] && [ -z "$other" ]; then
  # Our own services may hold their ports already.
  up=$(docker compose ps --services --status running 2>/dev/null)
  has() { printf '%s\n' "$up" | grep -qx "$1"; }
  has postgres || free 5433 "Postgres"
  has rustfs || free 9010 "the file storage"
  if [ "$1" = dev ]; then
    free 5173 "the console"
    free 8070 "the demo sites"
    free 8081 "the API"
    free 8082 "the collector"
  elif [ "$1" = demos ]; then
    taken 8082 && bad "pnpm dev is running, and would take the made-up traffic for today's. Stop it first."
  else
    has clickhouse || free 8124 "ClickHouse"
  fi
fi

[ -z "$wrong" ] && exit 0
printf 'This machine is not ready yet:%s\n' "$wrong" >&2
exit 1
