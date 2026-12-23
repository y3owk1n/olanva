#!/bin/sh
# Olanva from source: Postgres and RustFS in Docker, every package compiling on save, the
# collector, API and worker restarting on save, and the console served by Vite.
set -e
cd "$(dirname "$0")/.."
set -a
. ./dev.env
set +a

docker compose up -d --wait postgres rustfs
psql() { docker compose exec -T postgres psql -U olanva -tAc "$1" "${2:-olanva}"; }
[ "$(psql "select 1 from pg_database where datname = 'olanva_dev'")" = 1 ] || psql "create database olanva_dev"
# Nothing here has to outlive a power cut, and filling the demos writes a lot.
psql "alter database olanva_dev set synchronous_commit = off" >/dev/null

pnpm exec turbo run build --filter "@olanva/ingest..." --filter "@olanva/api..." --filter "@olanva/worker..." --filter "@olanva/cli..." --output-logs=errors-only
node apps/worker/dist/setup.js

# The first run makes an instance admin, and three clients with two months of traffic, one for each demo site.
if [ "$(psql 'select count(*) from auth."user"' olanva_dev)" = 0 ]; then
  node packages/cli/dist/main.js admin create --email dev@olanva.local --name Dev
  node apps/seed/src/demos.ts
fi
case "$OLANVA_PUBLIC_URL" in https:*) shop="http://localhost:8070" ;; *) shop="http://$(echo "$OLANVA_PUBLIC_URL" | sed 's|.*://||; s|:.*||'):8070" ;; esac
echo "console: $OLANVA_PUBLIC_URL  demo sites: $shop, $shop/company and $shop/school"

exec pnpm exec turbo run watch dev --env-mode=loose --output-logs=new-only --concurrency=40 \
  --filter "@olanva/ingest..." --filter "@olanva/api..." --filter "@olanva/worker..." --filter "@olanva/console" --filter "@olanva/seed"
