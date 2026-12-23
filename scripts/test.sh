#!/bin/sh
# Tests only the packages your changes touch, and those that use them, without a browser. pnpm test runs all of it.
set -e
cd "$(dirname "$0")/.."
sh scripts/ready.sh test
docker compose up -d --wait --quiet-pull
exec pnpm exec turbo run test --affected --filter '!@olanva/e2e' --output-logs=errors-only
