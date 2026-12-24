#!/bin/sh
# One image, one role per container.
set -e
kept=/app/keys

# B385: each key is the one that is set, or the one kept from before, or a new one.
keep() { # keep <file> <mode> <what is set> <a new one>
  if [ -n "$3" ]; then new=$3; elif [ -s "$kept/$1" ]; then return 0; else new=$4; fi
  (umask 077 && printf '%s' "$new" >"$kept/.$1") && chmod "$2" "$kept/.$1" && mv -f "$kept/.$1" "$kept/$1"
}
hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
key() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }
# Sets what isn't, from what was kept.
use() { # use <setting> <file>
  eval "is=\${$1:-}"
  [ -n "$is" ] || [ ! -r "$kept/$2" ] || export "$1=$(cat "$kept/$2")"
}

if [ "$1" != keys ]; then
  use OLANVA_SECRET_KEY secret_key
  use OLANVA_AUTH_SECRET auth_secret
  use PGPASSWORD db_password
  use AWS_ACCESS_KEY_ID s3_access_key
  use AWS_SECRET_ACCESS_KEY s3_secret_key
fi
case "$1" in
  keys)
    if [ "$2" = show ]; then
      printf 'OLANVA_SECRET_KEY=%s\nOLANVA_AUTH_SECRET=%s\n' "$(cat "$kept/secret_key")" "$(cat "$kept/auth_secret")"
      exit
    fi
    keep secret_key 400 "$OLANVA_SECRET_KEY" "$(key)"
    keep auth_secret 400 "$OLANVA_AUTH_SECRET" "$(key)"
    # Postgres and the storage read theirs as users of their own.
    keep db_password 444 "$OLANVA_DB_PASSWORD" "$(hex 24)"
    keep s3_access_key 444 "$OLANVA_S3_ACCESS_KEY" "$(hex 10)"
    keep s3_secret_key 444 "$OLANVA_S3_SECRET_KEY" "$(hex 20)"
    ;;
  setup) exec node /app/worker/dist/setup.js ;;
  ingest) exec node /app/ingest/dist/main.js ;;
  api) exec node /app/api/dist/main.js ;;
  worker) exec node /app/worker/dist/main.js ;;
  backup | restore) exec node /app/worker/dist/backup-run.js "$@" ;;
  cli) shift; exec node /app/cli/dist/main.js "$@" ;;
  *) echo "usage: run.sh keys|setup|ingest|api|worker|backup|restore|cli <args>" >&2; exit 2 ;;
esac
