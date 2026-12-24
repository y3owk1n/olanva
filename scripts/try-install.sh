#!/bin/sh
# B352, B384 to B388, B391: puts the last release on this machine as anyone would, upgrades it to the code here, and
# then installs that from nothing. Beside any Olanva that is here already.
#   scripts/try-install.sh [image]     (an image that is already built, instead of building this code)
set -eu
cd "$(dirname "$0")/.."
export COMPOSE_PROJECT_NAME=olanva-try OLANVA_API_PORT=127.0.0.1:8181 OLANVA_INGEST_PORT=127.0.0.1:8180
api=http://localhost:8181 collector=http://localhost:8180
export OLANVA_PUBLIC_URL=$api OLANVA_COLLECTOR_URL=$collector
code=$PWD box=$(mktemp -d)
clean() {
  [ ! -f "$box/compose.yaml" ] || (cd "$box" && docker compose --profile https --profile backup down -v >/dev/null 2>&1) || true
  rm -rf "$box"
}
trap clean EXIT
wrong() {
  printf 'WRONG: %s\n' "$*" >&2
  docker compose logs --tail 30 setup api >&2 2>/dev/null || true
  exit 1
}
right() { printf 'ok: %s\n' "$*"; }
call() { curl -sS -b "$box/jar" -c "$box/jar" -H 'content-type: application/json' -H "origin: $api" "$@"; }
status() { call -o /dev/null -w '%{http_code}' "$@"; }
pick() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" | head -1; }
ready() { curl -fsS -o /dev/null -o /dev/null --retry 40 --retry-delay 1 --retry-all-errors "$api/readyz" "$collector/readyz" 2>/dev/null || wrong "it isn't answering"; }
# What is sent has a name of its own, as the sh on a Mac splits {a,b} inside quotes in quotes.
sign_in() {
  body="{\"email\":\"try@shop.example\",\"password\":\"$1\"}"
  [ "$(status "$api/api/auth/sign-in/email" -d "$body")" = 200 ] || wrong "the admin can't sign in"
}
order() { # order <write key>:<secret> <id>
  body="{\"batch\":[{\"type\":\"track\",\"event\":\"Order Completed\",\"messageId\":\"$2\",\"userId\":\"u1\",\"properties\":{\"order_id\":\"$2\",\"total\":42,\"currency\":\"USD\"}}]}"
  [ "$(curl -sS -o /dev/null -w '%{http_code}' -u "$1" -H 'content-type: application/json' "$collector/v1/batch" -d "$body")" = 200 ]
}
shows() { # shows <workspace> <order>
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    ! call "$api/api/v1/w/$1/events?limit=100" | grep -q "$2" || return 0
    sleep 1
  done
  wrong "order $2 isn't in the console"
}
# Orders keep coming until orders_stop, which sets how many were $sent and $missed.
orders_start() {
  rm -f "$box/stop"
  (
    sent=0 missed=0
    while [ -d "$box" ] && [ ! -f "$box/stop" ]; do
      if order "$key" "$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)" 2>/dev/null; then sent=$((sent + 1)); else missed=$((missed + 1)); fi
      echo "$sent $missed" 2>/dev/null >"$box/count" || true
      sleep 0.2
    done
  ) &
}
orders_stop() {
  touch "$box/stop"
  wait
  read -r sent missed <"$box/count"
}
# As docs/operations.md says.
upgrade() {
  { docker compose run --rm -T setup </dev/null && docker compose up -d; } >"$box/said" 2>&1 || { cat "$box/said"; return 1; }
  ready
}
# As docs/operations.md says. Sets which it is.
backup() {
  docker compose run --rm -T backup >"$box/said" 2>&1 </dev/null || { cat "$box/said"; wrong "the backup didn't work"; }
  which=$(sed -n 's/^Backed up as \([^:]*\):.*/\1/p' "$box/said")
  [ -s "backups/$which/olanva.dump" ] && [ -s "backups/$which/olanva.keys" ] || wrong "the backup isn't there"
}
link() { docker compose logs --no-log-prefix setup | sed -n 's/.*start#\([0-9A-Z-]*\).*/\1/p' | tail -1; }

if [ $# -gt 0 ]; then new=$1; else
  new=olanva:try
  docker build -q -t "$new" . >/dev/null
fi
right "the image is $new"

# 1. An install of the last release, with a workspace, a tool's key and an order in it.
# Not one that is this very commit, as its image is still being built.
last=$(git tag --list 'v*' --no-contains HEAD --sort=-v:refname | head -1)
[ -n "$last" ] || wrong "no release is tagged here. Fetch the tags first"
cd "$box"
git -C "$code" show "$last:deploy/compose.yaml" >compose.yaml
if git -C "$code" cat-file -e "$last:deploy/install.sh" 2>/dev/null; then
  # 0.1.0 had its keys in .env.
  {
    echo "OLANVA_DB_PASSWORD=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
    echo "OLANVA_S3_ACCESS_KEY=$(od -An -N10 -tx1 /dev/urandom | tr -d ' \n')"
    echo "OLANVA_S3_SECRET_KEY=$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')"
    echo "OLANVA_SECRET_KEY=$(head -c 32 /dev/urandom | base64)"
    echo "OLANVA_AUTH_SECRET=$(head -c 32 /dev/urandom | base64)"
  } >.env
fi
docker compose up -d --quiet-pull 2>"$box/said" || { cat "$box/said"; wrong "$last didn't start"; }
ready
password=$(docker compose run --rm -T setup cli admin create --email try@shop.example 2>/dev/null </dev/null | sed -n 's/^password *\([^ ]*\).*/\1/p')
sign_in "$password"
ws=$(call "$api/api/v1/workspaces" -d '{"name":"Try shop"}' | pick id)
made=$(call "$api/api/v1/w/$ws/sources" -d '{"name":"server","type":"server"}')
key=$(echo "$made" | pick writeKey):$(echo "$made" | pick secret)
[ "$(status -X PUT "$api/api/v1/w/$ws/connections/hook" -d '{"module":"webhook","secrets":{"signingSecret":"a-secret-to-keep"}}')" -lt 300 ] || wrong "the tool's key wasn't saved"
order "$key" 11111111-1111-4111-8111-111111111111 || wrong "the order wasn't taken"
shows "$ws" 11111111-1111-4111-8111-111111111111
right "$last runs, with an order in it"

# 2. The upgrade, with orders coming in all the while.
export OLANVA_IMAGE=$new
cp "$code/deploy/compose.yaml" .
database=$(docker compose ps -q postgres)
mkdir backups
orders_start
backup
upgrade || wrong "the upgrade didn't work"
orders_stop
[ "$(docker compose ps -q postgres)" = "$database" ] || right "NOTE: this upgrade restarts the database, so say so in its notes"
sign_in "$password"
shows "$ws" 11111111-1111-4111-8111-111111111111
order "$key" 22222222-2222-4222-8222-222222222222 || wrong "an order after the upgrade wasn't taken"
shows "$ws" 22222222-2222-4222-8222-222222222222
right "it upgrades from $last, keeping everything ($sent orders taken meanwhile, $missed missed as everything restarted)"

# 3. The next upgrade, with a setting changed as a new version would. Its keys are kept, so .env has none.
echo OLANVA_SESSION_HOURS=100 >.env
orders_start
docker compose run --rm -T setup >"$box/said" 2>&1 </dev/null || { cat "$box/said"; wrong "it needs the keys in its .env"; }
orders_stop
[ "$sent" -gt 0 ] && [ "$missed" = 0 ] || wrong "it took $sent orders as the database changed, and missed $missed"
orders_start
upgrade || wrong "the next upgrade didn't work"
orders_stop
sign_in "$password"
docker compose run --rm -T keys show </dev/null 2>/dev/null | grep -q '^OLANVA_SECRET_KEY=.' || wrong "the keys can't be shown for a backup"
right "it keeps its own keys, and misses no order until it restarts ($missed then, of $((sent + missed)))"

# 4. An upgrade that fails leaves what ran before running.
# Events are written to the raw log every 10 seconds. Until then they are in the database.
for _ in $(seq 20); do
  [ "$(docker compose exec -T postgres psql -U olanva -qtAc 'select count(*) from raw_outbox' </dev/null)" != 0 ] || break
  sleep 1
done
first=$which
backup
[ "$which" != "$first" ] || wrong "the second backup is the first one"
before=$(docker compose ps -q ingest api worker)
docker compose exec -T postgres psql -U olanva -qtA </dev/null \
  -c "insert into drizzle.__drizzle_migrations (hash, created_at) values ('later', 9999999999999)"
echo OLANVA_SESSION_HOURS=99 >.env
orders_start
! upgrade >/dev/null || wrong "an older version started on a newer database"
sleep 1
orders_stop
grep -q "A newer Olanva has used this database" "$box/said" || wrong "it didn't say why"
[ "$(docker compose ps -q ingest api worker)" = "$before" ] || wrong "it replaced what was running"
[ "$sent" -gt 0 ] && [ "$missed" = 0 ] || wrong "it took $sent orders meanwhile, and missed $missed"
right "one that can't go on leaves what ran before running ($sent orders taken meanwhile, none missed)"

# 5. The backup on a server that has nothing, as docs/operations.md says.
docker compose --profile backup down -v >/dev/null 2>&1
cat "backups/$which/olanva.keys" >>.env
docker compose up -d --wait postgres rustfs >"$box/said" 2>&1 || { cat "$box/said"; wrong "the database didn't start"; }
docker compose run --rm -T setup >"$box/said" 2>&1 </dev/null || { cat "$box/said"; wrong "setup didn't run"; }
docker compose exec -T postgres pg_restore -U olanva -d olanva --clean --if-exists <"backups/$which/olanva.dump" || wrong "the backup didn't go in"
docker compose run --rm -T --no-deps backup restore "$which" >"$box/said" 2>&1 </dev/null || { cat "$box/said"; wrong "the raw log didn't go back"; }
grep -q '^[1-9][0-9]* files of the raw log are back' "$box/said" || { cat "$box/said"; wrong "no event came back to the raw log"; }
docker compose up -d >"$box/said" 2>&1 || { cat "$box/said"; wrong "it didn't start on the backup"; }
ready
sign_in "$password"
shows "$ws" 22222222-2222-4222-8222-222222222222
docker compose run --rm -T setup >"$box/said" 2>&1 </dev/null || { cat "$box/said"; wrong "the tools' keys don't open"; }
right "a backup goes on a server that has nothing, with every event and the tools' keys"

# 6. From nothing, with the one file.
docker compose down -v >/dev/null 2>&1
rm -f jar .env
docker compose up -d --quiet-pull 2>"$box/said" || { cat "$box/said"; wrong "it didn't start"; }
ready
first=$(link)
[ -n "$first" ] || wrong "setup didn't print a link"
body="{\"code\":\"$first\",\"email\":\"try@shop.example\",\"password\":\"a long password\"}"
[ "$(status "$api/api/first-account" -d "$body")" = 201 ] || wrong "the first account wasn't made"
sign_in "a long password"
docker compose run --rm -T setup >"$box/said" 2>&1 </dev/null || { cat "$box/said"; wrong "setup didn't run again"; }
! grep -q 'start#' "$box/said" || wrong "it still offers the first account"
curl -fsS "$api/server.tgz" | tar tzf - | grep -q "^package/dist/index.js$" || wrong "it doesn't give out its server library"
right "it installs from one file"

# 7. B387: behind the proxy that comes with it, at an address copied from a browser, with one for the collector
# that nobody could use.
docker compose down -v >/dev/null 2>&1
export COMPOSE_PROFILES=https OLANVA_HTTP_PORT=127.0.0.1:8190 OLANVA_HTTPS_PORT=127.0.0.1:8143
export OLANVA_PUBLIC_URL=https://localhost/ OLANVA_COLLECTOR_URL=collector.shop.example
docker compose up -d --quiet-pull 2>"$box/said" || { cat "$box/said"; wrong "it didn't start with its proxy"; }
ready
page() { curl -ksS --retry 20 --retry-delay 1 --retry-all-errors "https://localhost:8143$1"; }
page /start | grep -q '<html' || wrong "the console isn't behind the proxy"
page '/v1/sdk.js?k=none' | grep -q 'unknown write key' || wrong "the collector isn't behind the proxy"
docker compose logs api 2>/dev/null | grep -q "OLANVA_COLLECTOR_URL needs https://" || wrong "it didn't say the collector's address is wrong"
right "it comes with HTTPS"
