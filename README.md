# Fluxwren

An open source, self-hosted customer data platform built for marketers.
Collect an event once, on your own domain, and deliver it to every tool that
needs it, from the browser, the server, or both, with consent attached.

Status: early development. The spec is in `prd/`, starting with
`prd/product.md`.

## Development

The toolchain (Node and pnpm) is pinned in `oku.toml`. Tests need the
Postgres and RustFS services from `compose.yaml`.

```
oku sync
oku allow
docker compose up -d --wait
pnpm install
pnpm --filter @fluxwren/e2e exec playwright install chromium webkit
pnpm test
```

## Licence

Apache-2.0. See `LICENSE`.
