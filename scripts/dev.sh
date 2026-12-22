#!/bin/sh
# Fluxwren from source: Postgres and RustFS in Docker, every package compiling on save, the
# collector, API and worker restarting on save, and the console served by Vite.
set -e
cd "$(dirname "$0")/.."
set -a
. ./dev.env
set +a

docker compose up -d --wait postgres rustfs
psql() { docker compose exec -T postgres psql -U fluxwren -tAc "$1" "${2:-fluxwren}"; }
[ "$(psql "select 1 from pg_database where datname = 'fluxwren_dev'")" = 1 ] || psql "create database fluxwren_dev"

pnpm exec turbo run build --filter "@fluxwren/ingest..." --filter "@fluxwren/api..." --filter "@fluxwren/worker..." --filter "@fluxwren/cli..." --output-logs=errors-only
node apps/worker/dist/setup.js

# The first run makes an instance admin, and a workspace with two months of a shop's traffic.
if [ "$(psql 'select count(*) from auth."user"' fluxwren_dev)" = 0 ]; then
  node packages/cli/dist/main.js admin create --email dev@fluxwren.local --name Dev
  ws=$(node packages/cli/dist/main.js workspace create "Dev shop" --owner dev@fluxwren.local --json | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  node apps/seed/src/seed.ts --workspace "$ws"
fi
case "$FW_PUBLIC_URL" in https:*) shop="http://localhost:8070" ;; *) shop="http://$(echo "$FW_PUBLIC_URL" | sed 's|.*://||; s|:.*||'):8070" ;; esac
echo "console: $FW_PUBLIC_URL  demo shop: $shop"

exec pnpm exec turbo run watch dev --env-mode=loose --output-logs=new-only --concurrency=40 \
  --filter "@fluxwren/ingest..." --filter "@fluxwren/api..." --filter "@fluxwren/worker..." --filter "@fluxwren/console" --filter "@fluxwren/seed"
