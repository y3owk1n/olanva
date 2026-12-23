#!/bin/sh
# Installs Olanva on this server, or brings it up to the code beside it when it is here already.
#   deploy/install.sh olanva.shop.example --email you@shop.example
# Asks for what isn't given. Changes nothing outside this folder and Docker.
set -eu
cd "$(dirname "$0")"

usage() {
  cat <<'TEXT'
usage: install.sh [address] [--email you@shop.example] [--own-proxy] [--build]

  address      where people open Olanva, such as olanva.shop.example, with its DNS
               pointing at this server. localhost tries it on this machine.
  --email      makes the first admin, and prints a password once.
  --own-proxy  you have a proxy that handles HTTPS, so none is started here.
  --build      builds the code beside this instead of downloading its release.
TEXT
}
say() { printf '%s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
ask() { # ask <question>, answered on the terminal
  [ -t 0 ] || return 0
  printf '%s ' "$1" >&2
  read -r answer || true
  printf '%s' "$answer"
}

host='' email='' proxy='' build=''
while [ $# -gt 0 ]; do
  case "$1" in
    --email) [ $# -gt 1 ] || stop "--email needs an address"; email=$2; shift ;;
    --own-proxy) proxy=own ;;
    --build) build=yes ;;
    -h | --help) usage; exit 0 ;;
    -*) usage >&2; stop "There is no option $1." ;;
    *) [ -z "$host" ] || stop "Give one address, not two."; host=$1 ;;
  esac
  shift
done

command -v docker >/dev/null 2>&1 || stop "Docker isn't here. Install it first: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 || stop "Docker Compose isn't here. Install it first: https://docs.docker.com/compose/install/"
docker info >/dev/null 2>&1 || stop "Docker isn't running, or you may not use it. Start it, or run this with sudo."

# Another folder's Olanva under the same name shares its database, which this one would take over.
name=${COMPOSE_PROJECT_NAME:-olanva}
other=$(docker ps -a --filter "label=com.docker.compose.project=$name" --format '{{.Label "com.docker.compose.project.config_files"}}' | grep -vxF "$PWD/compose.yaml" | head -1 || true)
[ -z "$other" ] || stop "Docker has another project called $name, from $other. Nothing was changed.
To keep the two apart, set a name first: export COMPOSE_PROJECT_NAME=olanva2"

secret() { # secret <bytes>, as hex, which is safe in an address
  od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'
}
key32() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }
have() { grep -q "^$1=" .env; }

new=''
if [ ! -f .env ]; then
  [ -n "$host" ] || host=$(ask "Where will people open it, such as olanva.shop.example? (localhost to try it here)")
  [ -n "$host" ] || { usage >&2; stop "Give the address it will be at."; }
  host=$(printf '%s' "$host" | sed -e 's#^https\{0,1\}://##' -e 's#/.*$##' | tr 'A-Z' 'a-z')
  case "$host" in
    *[!a-z0-9.-]* | .* | -*) stop "$host isn't an address. Give a name such as olanva.shop.example." ;;
    localhost) ;;
    *.*) ;;
    *) stop "$host isn't an address people can reach. Give a name such as olanva.shop.example." ;;
  esac
  [ -n "$email" ] || email=$(ask "Your email, for the first admin?")

  api=${OLANVA_API_PORT:-127.0.0.1:8081}
  ingest=${OLANVA_INGEST_PORT:-127.0.0.1:8080}
  umask 077
  {
    say "# Made by install.sh. Every other setting is in .env.example."
    say "OLANVA_DB_PASSWORD=$(secret 24)"
    say "OLANVA_S3_ACCESS_KEY=$(secret 10)"
    say "OLANVA_S3_SECRET_KEY=$(secret 20)"
    say "# Encrypts the keys of your tools. Keep a copy somewhere else."
    say "OLANVA_SECRET_KEY=$(key32)"
    say "OLANVA_AUTH_SECRET=$(key32)"
    say "OLANVA_API_PORT=$api"
    say "OLANVA_INGEST_PORT=$ingest"
    if [ "$host" = localhost ]; then
      say "OLANVA_PUBLIC_URL=http://localhost:${api##*:}"
      say "OLANVA_COLLECTOR_URL=http://localhost:${ingest##*:}"
    else
      say "OLANVA_PUBLIC_URL=https://$host"
      say "OLANVA_COLLECTOR_URL=https://$host"
      if [ -z "$proxy" ]; then
        say "# The addresses the proxy here answers on, and gets certificates for."
        say "OLANVA_HOSTS=$host"
        say "COMPOSE_PROFILES=https"
      fi
    fi
  } >.env.part
  mv .env.part .env
  new=yes
else
  say "Olanva is set up here already, so this brings it up to the code beside it. Its settings in deploy/.env stay."
  [ -z "$host" ] || say "The address is one of them, so $host is left out."
  for k in OLANVA_DB_PASSWORD OLANVA_SECRET_KEY OLANVA_AUTH_SECRET OLANVA_PUBLIC_URL; do have "$k" || stop "deploy/.env has no $k. Set it, then run this again."; done
fi
url=$(sed -n 's/^OLANVA_PUBLIC_URL=//p' .env | tail -1)

say ""
if [ -z "$build" ]; then
  say "Downloading Olanva."
  if ! docker compose pull --quiet setup; then
    say "This version can't be downloaded, so it is built here instead."
    build=yes
  fi
fi
[ -z "$build" ] || say "Building it takes several minutes the first time."
if ! docker compose up -d ${build:+--build}; then
  docker compose logs --tail 20 setup 2>/dev/null || true
  [ -z "$new" ] || say "Its settings are kept in deploy/.env."
  stop "It didn't start. What went wrong is above. Run this again once it is put right."
fi

say "Waiting for it to be ready."
i=0
until docker compose exec -T api node -e "fetch('http://127.0.0.1:8080/readyz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -lt 60 ] || { docker compose logs --tail 20 api; stop "It started and isn't answering. Its last lines are above."; }
  sleep 2
done

if [ -n "$email" ]; then
  say ""
  docker compose run --rm -T setup cli admin create --email "$email" || say "No admin was made. If there is one already, sign in as them."
fi

say ""
say "Olanva is at $url"
case "$url" in
  https://*)
    if command -v curl >/dev/null 2>&1; then
      i=0
      until curl -fsS -o /dev/null --max-time 5 "$url/readyz" 2>/dev/null; do
        i=$((i + 1))
        if [ "$i" -ge 12 ]; then
          say "It can't be opened there yet. Check that its DNS points at this server and that ports 80 and 443 are open. The certificate comes by itself once they are."
          break
        fi
        sleep 5
      done
    fi
    ;;
esac
if [ -n "$new" ]; then
  say "Keep a copy of deploy/.env somewhere safe. Without its OLANVA_SECRET_KEY, every tool's key has to be pasted in again."
fi
[ -z "$new" ] || [ -n "$email" ] || say "To make an admin: cd $PWD && docker compose run --rm setup cli admin create --email you@shop.example"
