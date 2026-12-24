#!/bin/sh
# Olanva from source: Postgres and RustFS in Docker, every package compiling on save, the
# collector, API and worker restarting on save, and the console served by Vite.
set -e
cd "$(dirname "$0")/.."
sh scripts/ready.sh dev
. scripts/prepare.sh
case "$OLANVA_PUBLIC_URL" in https:*) demos="${OLANVA_DEMO_URL:-http://localhost:8070}" ;; *) demos="http://$host:8070" ;; esac
filled=$(psql "select count(*) from ad_costs" olanva_dev)

# Said once it can be opened, under what the first builds print.
(
  i=0
  until node -e "Promise.all(['http://localhost:5173', 'http://localhost:8081/readyz', 'http://localhost:8082/readyz', 'http://localhost:8070'].map((u) => fetch(u).then((r) => r.ok || process.exit(1)))).catch(() => process.exit(1))" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 90 ] || exit 0
    sleep 2
  done
  say "Olanva is ready.
  Console     $OLANVA_PUBLIC_URL
$(sed "s/^instance admin/  Sign in    /; s/^password       /  Password   /; s/  (shown once.*//" .dev-login 2>/dev/null || echo "  Sign in     as you did before")
  Demo shop   $demos, whose visits show up in the console"
  [ "$filled" != 0 ] || say "It starts empty. For two months of made-up customers to look at, stop this and run: pnpm demos"
) &

# Through a pipe with a name, so that Ctrl-C and how it ends are still turbo's own.
pipe=$(mktemp -u) && mkfifo "$pipe"
(exec <"$pipe" && rm "$pipe" && exec node scripts/quiet.mjs) &
[ ! -t 1 ] || color=--color
exec pnpm exec turbo run watch dev --env-mode=loose --output-logs=new-only --concurrency=40 $color \
  --filter "@olanva/ingest..." --filter "@olanva/api..." --filter "@olanva/worker..." --filter "@olanva/console" --filter "@olanva/seed" >"$pipe" 2>&1
