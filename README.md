# Fluxwren

An open source, self-hosted customer data platform built for marketers.
Collect an event once, on your own domain, and deliver it to every tool that
needs it, from the browser, the server, or both, with consent attached.

Status: early development. The spec is in `prd/`, starting with
`prd/product.md`.

## Self-hosting

```
cd deploy
cp .env.example .env   # set every value
docker compose up -d
docker compose run --rm setup cli workspace create "My shop"
docker compose run --rm setup cli source create --workspace <id> --name web --type browser --origin https://shop.example
```

Then forward `/_e/` on your site to the collector with a recipe from
`packages/recipes/files/`, and paste the tag from its `README.md`.

## Development

The toolchain (Node and pnpm) is pinned in `oku.toml`. Tests need the
Postgres, RustFS and ClickHouse services from `compose.yaml`.

```
oku sync
oku allow
docker compose up -d --wait
pnpm install
pnpm --filter @fluxwren/e2e exec playwright install chromium firefox webkit
# Bun and Deno for the server SDK runtime test come from oku.toml.
pnpm test
```

To run it from source, with each change live:

```
pnpm dev
```

That starts Postgres and RustFS, makes a `fluxwren_dev` database, and on the
first run prints an admin's password and makes a workspace filled with two
months of a small shop's traffic. To fill another workspace, stop `pnpm dev`
and run `pnpm seed --workspace <id>`. The console is at
http://localhost:5173 and updates as you edit. A demo shop at
http://localhost:8070 sends its clicks to it. The collector (port 8082), API
(8081) and worker restart when their code changes. To open the console from
another machine, start it with `FW_PUBLIC_URL=http://<that name>:5173 pnpm dev`.
Settings are in `dev.env`.

## Licence

Apache-2.0. See `LICENSE`.
