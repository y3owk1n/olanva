#!/bin/sh
# One image, one role per container.
set -e
case "$1" in
  setup) exec node /app/worker/dist/setup.js ;;
  ingest) exec node /app/ingest/dist/main.js ;;
  api) exec node /app/api/dist/main.js ;;
  worker) exec node /app/worker/dist/main.js ;;
  cli) shift; exec node /app/cli/dist/main.js "$@" ;;
  *) echo "usage: run.sh setup|ingest|api|worker|cli <args>" >&2; exit 2 ;;
esac
