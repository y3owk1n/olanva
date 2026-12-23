#!/bin/sh
# Fills the demo clients with made-up traffic, or brings them up to yesterday. Only if you want it.
#   pnpm demos [--days 60]
set -e
cd "$(dirname "$0")/.."
sh scripts/ready.sh demos
. scripts/prepare.sh
say "Filling three demo clients. This takes a minute or a few."
node apps/seed/src/demos.ts "$@"
say "Done. Start it with: pnpm dev"
