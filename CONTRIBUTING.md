# Contributing

Olanva is in alpha, and its shape still changes. Open an issue before a large
change. Report a security problem [in private](SECURITY.md) instead.

## Run it from source

The toolchain is pinned in `oku.toml` ([oku](https://github.com/y3owk1n/oku)):
Node 26, pnpm, and Bun and Deno for one SDK test. You also need Docker.

```sh
oku sync
oku allow
pnpm install
pnpm dev
```

`pnpm dev` starts Postgres and object storage in Docker and restarts each part
when you save. On its first run it prints an admin's password, and fills
three demo clients.

|                               |                                                          |
| ----------------------------- | -------------------------------------------------------- |
| http://localhost:5173         | The console                                              |
| http://localhost:8070         | A demo shop, with what to try and what each click sends  |
| http://localhost:8070/spring  | Its landing page, one of two a page test compares        |
| http://localhost:8070/company | The same for one that sells to companies, through a form |
| http://localhost:8070/school  | The same for one that sells to people, through a form    |
| http://localhost:8081         | The API                                                  |
| http://localhost:8082         | The collector                                            |

Each demo site is a client of its own, in one group: a shop, a company that sells to companies and a
school that sells to people. The first `pnpm dev` fills all three with two months of traffic, which takes
a few minutes. Later, stop it and run `pnpm demos` to bring them up to yesterday, and to add what an older
one lacks.

The demos' WhatsApp link opens a number kept for examples. To send a real message, start with
`DEMO_WHATSAPP=<your number, with its country code>`.

To open the console from another machine, start it with
`OLANVA_PUBLIC_URL=http://<that name>:5173 pnpm dev`. With Tailscale it can be https:

```sh
tailscale serve --bg --https=443 http://localhost:5173
tailscale serve --bg --https=8443 http://localhost:8070
tailscale serve --bg --https=8444 http://localhost:8082
H=https://<machine>.<tailnet>.ts.net
OLANVA_PUBLIC_URL=$H OLANVA_COLLECTOR_URL=$H:8444 pnpm dev
```

Then add `$H:8443` to the website's addresses under Sources, so the demo's visits
count. For new demo clients, set `OLANVA_DEMO_URL=$H:8443` too and it is there from the start.
`tailscale serve reset` undoes the first part.

To fill another workspace, stop it and run `pnpm seed --workspace <id>`. Settings
are in `dev.env`.

A change in `integrations/` needs a restart to show.

## Format and lint

```sh
pnpm format   # lays out every file, by Oxfmt
pnpm lint     # finds mistakes, by Oxlint, with types
pnpm check    # both, changing nothing
```

Most editors format on save with the Oxc extension. To keep the big formatting commit out of `git blame`,
run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once.

## Test

```sh
docker compose up -d --wait
pnpm --filter @olanva/e2e exec playwright install chromium firefox webkit
pnpm test
```

While working, run only what you touched, such as
`pnpm --filter @olanva/e2e exec playwright test -g "B306" --project=chromium`.

What runs on a site is tried in three browsers and the console in one. Before a
release, or after changing how the console's pages load, print or download, run
`pnpm --filter @olanva/e2e test:all`.

Each promise in `prd/behaviours.md` has a number, and its test starts with it. A
change in behaviour changes that file and its test together. Nothing else needs
a test.

## Measure its speed

Against a Postgres of its own, held to a small server's size:

```sh
docker run -d --name olanva-bench --cpus 2 --memory 4g -p 5434:5432 \
  -e POSTGRES_USER=olanva -e POSTGRES_PASSWORD=olanva -e POSTGRES_DB=olanva \
  postgres:18 -c shared_preload_libraries=pg_stat_statements -c shared_buffers=1GB

pnpm bench --rate 1000 --seconds 30   # events a second, from collected to sent
node scripts/bench-console.mjs        # how long each page takes with 5 million events
docker rm -f -v olanva-bench
```

Something else working hard on the machine changes the numbers more than most code
does. To compare two versions, run them in turn.

## Where things are

|                       |                                                                |
| --------------------- | -------------------------------------------------------------- |
| `apps/ingest`         | Collects events and serves the browser SDK                     |
| `apps/worker`         | Identity, profiles, routing, delivery, erasure                 |
| `apps/api`            | The API, and serves the console                                |
| `apps/console`        | The console, in React                                          |
| `integrations/`       | One package for each built-in tool                             |
| `packages/plugin-kit` | What every tool is built on                                    |
| `packages/catalogue`  | The list of built-in tools                                     |
| `packages/platforms`  | What Olanva knows of each ad platform                          |
| `packages/intake`     | Taking events in, whoever brings them                          |
| `packages/people`     | Who each person is, and what is known of them                  |
| `packages/insights`   | The numbers                                                    |
| `packages/api-types`  | What the API answers with, for it and the console alike        |
| `packages/`           | The rest that is shared, and the SDKs                          |
| `index/`              | The plugin index                                               |
| `deploy/`             | What a real install runs                                       |
| `prd/`                | The spec. Start with `product.md`, then `decisions.md` for why |

An app is used by no other app. What two need goes in a package. In the console, `lib` and
`components` never use a page, and a big page has a folder of its own. `pnpm lint` holds to this.

## Add something

|                           |                                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------- |
| A built-in tool           | `pnpm new-tool acme "Acme"`, then fill in its folder as [plugins](docs/plugins.md) says             |
| An ad platform            | One entry in `packages/platforms/src/index.ts`. Its click ids, link tags and channel follow from it |
| A page in the console     | A file or folder in `apps/console/src/pages`, a route in `main.tsx`, a line in `app/nav.ts`         |
| Something the API serves  | A file in `apps/api/src`, added in `routes.ts`. Its answer's shape goes in `packages/api-types`     |
| Something the worker does | A file in `apps/worker/src`, and how often it runs in `main.ts`                                     |
| A table                   | Its area's file in `packages/db/src/schema`, then `SELECT ol_isolate('its_name');` in its migration |
| A route on the collector  | A file in `apps/ingest/src`, added in `app.ts`                                                      |

## An integration's page

Each folder in `integrations/` has a README. What it sends, its settings and how to set it up are
made from its code by `pnpm readmes`, after a build. The words above the mark are written by hand:
what it is for, what is particular about it, and how far it has been tested. A test fails when one is
out of date.

## Commits

One change each, written as `type(scope): short command`, such as
`fix(links): keep pasted url`. [AGENTS.md](AGENTS.md) has the full rule.
