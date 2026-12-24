# What pnpm dev and pnpm demos both need first: the services, a build, a login and one small workspace the demo
# sites send to. Quick when it is all there. Read by them, not run by itself.
set -a
. ./dev.env
set +a
say() { printf '\n%s\n' "$*"; }
psql() { docker compose exec -T postgres psql -U olanva -tAc "$1" "${2:-olanva}"; }

say "Starting the database and file storage. The first time downloads them."
docker compose up -d --wait --quiet-pull postgres rustfs
[ "$(psql "select 1 from pg_database where datname = 'olanva_dev'")" = 1 ] || psql "create database olanva_dev"
# Nothing here has to outlive a power cut, and filling the demos writes a lot.
psql "alter database olanva_dev set synchronous_commit = off" >/dev/null

say "Building."
pnpm exec turbo run build --filter "@olanva/ingest..." --filter "@olanva/api..." --filter "@olanva/worker..." --filter "@olanva/cli..." --output-logs=errors-only
# With no address it doesn't offer the first account, which is made below.
OLANVA_PUBLIC_URL= node apps/worker/dist/setup.js

host=$(echo "$OLANVA_PUBLIC_URL" | sed 's|.*://||; s|[:/].*||')
if [ "$(psql 'select count(*) from auth."user"' olanva_dev)" = 0 ]; then
  # Kept here, as it is only this machine's and is made once.
  (umask 077 && node packages/cli/dist/main.js admin create --email dev@olanva.local --name Dev >.dev-login)
  node apps/seed/src/demos.ts --empty
fi
