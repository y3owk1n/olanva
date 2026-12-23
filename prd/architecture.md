# Architecture

## Flow

```
browser SDK ---- POST /_e/v1/batch (site origin) ------.
  | runs browser parts of destinations                 |
  | (same map, same event id)                          v
  v                                   site proxy -> collector
vendor tags / vendor endpoints                          |
                                                        | suppression, plan verdict, enrich, cookies
server SDK ---- POST /v1/batch (write key + secret) --->| write raw log (bucket)
  ^ request context bridge reads cookies                | enqueue (Postgres)       (200 here)
                                                        v
                                                     router
                    blocked? -> suppression -> identity -> profile -> fan out
                                                        |
                                                        v
                                           delivery jobs, one per destination
                                                        |
                                                        v
                                     delivery workers: batch -> map -> send
                                       retry with backoff -> dead letter queue
                                                        |
                                                        v
                                          vendor APIs, warehouses, webhooks
```

The collector answers once the event is in the queue (D10). Everything after
that is asynchronous. The browser parts of destinations run on the page in
parallel with the post to the collector. After a browser part runs, the SDK
sends a receipt (`POST /v1/receipts` with event id, destination and outcome)
and the router records that delivery as `fired` or `failed`. A browser
delivery with no receipt after 24 hours becomes `unconfirmed`.

## Repo layout

A pnpm workspace.

```
packages/spec/          wire format types, zod schemas, consent and identifier types
packages/db/            Drizzle schema, migrations, connection   @olanva/db
packages/ids/           UUIDv7 and the derived event id (D8), no dependencies, any runtime
packages/testkit/       test helpers: a migrated database and a bucket per test file
packages/browser/       browser SDK                          @olanva/browser
packages/server/        server SDK, request context bridge   @olanva/server
packages/plugin-kit/    the module contract, helpers, manifest and contract check   @olanva/plugin-kit
integrations/<vendor>/  one built-in plugin per vendor (D37)  @olanva/<vendor>
packages/catalogue/     every built-in tool, in and out      @olanva/catalogue
packages/platforms/     what is known of each ad platform    @olanva/platforms
packages/files/         customers, sales and costs from a file   @olanva/files
packages/insights/      sales, channels and journeys (D38)      @olanva/insights
packages/intake/        taking events in: the queue, the raw log, a connector's events   @olanva/intake
packages/people/        who each person is: found, joined, apart, in which audience   @olanva/people
packages/api-types/     what the admin API answers with, for it and the console   @olanva/api-types
packages/plugins/       installs and loads plugins (D30)      @olanva/plugins
index/                  the plugin index, one file per plugin (D37)
packages/config/        defineConfig, config schema, build   @olanva/config
packages/cli/           olanva init | workspace | source | pull | push | types | tail | replay | erase | export | doctor
apps/ingest/            Hono: collector, receipts, source webhooks
apps/api/               Hono: admin API, Better Auth, serves the console build
apps/worker/            router, delivery workers, timed jobs (pulls, audiences, syncs, alerts)
apps/console/           Vite SPA: editor, drafts, approvals, preview, test, health, setup checklist
e2e/                    Playwright (Chromium, Firefox, WebKit) against a page and collector on one origin
packages/recipes/       own-origin proxy snippets per platform, and the tag
deploy/                 compose.yaml, one-click host templates
```

Apps use packages and never each other, a built-in tool uses the plugin kit alone, and the console's
shared parts never use a page. The linter refuses anything else (D72).

`ingest`, `api` and `worker` build into one image with a role flag. The
stack is D28.

Until the admin API exists (step 3), the CLI is an operator tool that talks
to Postgres through `DATABASE_URL`. From step 3 it talks to the admin API
with an API key, and the commands keep their names and output.

## Wire format

Segment-shaped (D3). Endpoints on the collector:

```
POST /v1/batch          { batch: Event[], sentAt, writeKey }
POST /v1/b               same as /v1/batch, the path analytics.js batches to
POST /v1/{t,i,p,s,g,a}  one event, Segment path aliases
POST /v1/receipts       browser part outcomes: { eventId, destination, outcome, error? }[]
POST /v1/hooks/:source  source connector webhooks, signature checked over the raw body (D27).
                        401 unsigned or badly signed, 200 for a signed request it ignores or
                        cannot read (counted as rejected, B189)
GET  /v1/sdk.js         browser bundle for this source
POST /v1/consent        the page's consent answer. Sets ol_consent, and ol_id once identity is granted (D5)
POST /v1/tagger/session { token } from a console link, swapped once for a session secret (B167)
POST /v1/tagger/rules   with the secret: the draft's rules and planned event names (B163)
GET  /v1/tagger.js      test on URL and the tagger, loaded in place of the client during a session
```

Extensions under `context`:

```
context.consent   { purposes: string[], signals: { tcf?, gpp?, gcm?, gpc?, cmp? }, pending?: true }
context.ephemeral true when anonymousId is page scoped, before or without the identity purpose (B5)
context.session   { id, startedAt }
context.clickIds  { gclid?, gbraid?, wbraid?, fbclid?, ttclid?, msclkid?, li_fat_id?, ScCid?, epik?, oppref?, rdt_cid? }
context.clickSeen { <click id>: <ms when first seen> }, for Meta's fbc (B47)
context.cookies   { _fbp?, _fbc?, _ttp?, _scid?, _epik?, _ga?, "_ga_<id>"?, _gcl_aw? }
context.ip, context.userAgent
context.sameAs    other anonymous ids of this browser, only ever from the collector, on a consent record (B330)
context.rule      the codeless rule that emitted the event (B164)
```

The collector fills `ip`, `userAgent`, `cookies`, `clickIds` and
`clickSeen` on browser events from the request, as `fromRequest` does for a
backend (B20). The IP comes from `X-Forwarded-For` past the hops
`OLANVA_TRUSTED_PROXIES` names, since the collector always sits behind the
site's own path (D4).

```

```

Server sources authenticate with the write key and a secret in a basic auth
header, or the write key alone when the source sets `auth: "writeKey"` for
Segment library compatibility (D3). Browser sources send the write key only
and are bound to the origins the config allows.

## Browser SDK

- Loaded from the own-origin path as one bundle the collector assembles on publish (D16). A source with a collect host (D4) loads it from that host instead, and the SDK then sends to the host it came from, with `credentials: "include"`.
- Counts each page once it settles, by path, unless the site counted it or the tag says `data-pages="off"` (B328). Starts only once a page loaded ahead is opened.
- Holds a queue in memory and in `localStorage`. Flushes on 10 events, 2
  seconds, or `pagehide` (via `sendBeacon` or `fetch` with `keepalive`).
- Sends the CMP's answer to `/v1/consent` as soon as it arrives on each
  page, and again on every change. The response sets `ol_consent`, sets or
  refreshes `ol_id` once identity is granted, and returns the anonymous id
  and session the page then uses (D5).
- Sends click ids from the landing URL to the collector, which keeps them in
  `ol_id`. Reads `gclid` and a fallback param the user configures, since
  Safari strips the first.
- Waits for consent. Events before the answer wait in page memory and leave
  once it arrives, with the answer attached. They all reach the collector,
  and the router gates them per destination (D11).
- With several domains in the workspace, adds `ol_from` to a link between them as it is
  clicked, and takes it from the address on arrival (B330).
- Runs the browser part of each destination the event's path includes, with
  the same `map` output and event id.
- Opened from a console link with `#ol-tagger=<token>`, it moves the token
  to `sessionStorage`, strips the fragment, and loads `tagger.js` in place
  of the client. Nothing is sent from that tab until the session ends.
  Test on URL runs the draft's rules through the same engine with a
  recorder. The tagger hands a picked rule to the console in the console
  URL's fragment, where the signed-in editor adds it to the draft (D24).

## Server SDK

```ts
import { createOlanva } from "@olanva/server";

const olanva = createOlanva({
  endpoint: "https://collector.internal", writeKey, secret, workspaceId,
  ip: { header: "x-forwarded-for", trusted: ["10.0.0.0/8"] },  // or trusted: "all" behind a platform proxy
});
const ctx = olanva.fromRequest(req);  // anonymous id, session, consent, click ids, vendor cookies, ip, ua
await ctx.track("Order Completed", { orderId, revenue }, { dedupKey: orderId });  // same id as the browser's (D8)
await olanva.flush();  // before a serverless handler returns
```

`fromRequest` takes a Fetch `Request` or a Node `IncomingMessage`. The client
IP comes from the configured header only when the peer is trusted, walking
`X-Forwarded-For` from the right past trusted hops (B21). A Fetch `Request`
has no peer address, so pass `{ remoteAddress }` or use `trusted: "all"`.

- `fromRequest` reads `ol_id`, `ol_consent` and the vendor cookies from
  the request, and the client IP from a trusted proxy header list.
- With no request, events need an explicit `userId` or `anonymousId` and an
  explicit consent state, or the router treats them as `necessary` only.
- Batches and retries like the browser SDK. Works in Node, Bun, Deno and edge
  runtimes through `fetch`.

## Cookies

Set by the collector from step 4 (D5), read by the server SDK from step 2.
Host-only on the own-origin path. Through a collect host they carry
`Domain=` its parent, so the site's own server gets them too.
On the own-origin path they carry `Domain=` too when the workspace has a site and
its subdomains (B330), and then say so in `d`, which tells them from one left on the
host alone. That one is taken in and cleared.
Both are `1.` then base64url of JSON, so a later version can change the
shape. They hold identifiers and choices, not credentials, so they are not
signed.

```
ol_id       { a: anonymousId, s: { id, st: startedAtMs, at: lastSeenMs }, c: { gclid: { v, t: capturedAtMs }, ... }, d?: domain }
ol_consent  { p: [granted purposes], t: decidedAtMs, cv: configVersion, d?: domain }
```

## Config

The console edits config as a draft and publishes versions (D7). This is the
same config as a file, as `olanva pull` writes it and `olanva push` reads it.
Credentials appear only as connection names. `olanva pull` never writes a
secret (B124).

```ts
export default defineConfig({
  sources: { web: { type: "browser", origins: ["https://shop.example"] }, api: { type: "server" } },
  consent: {
    purposes: ["necessary", "analytics", "marketing"],
    adapter: tcf({ analytics: [1, 8, 9], marketing: [1, 3, 4] }),
    gpc: { deny: ["marketing"] },
  },
  plan: { "Order Completed": { properties: z.object({ orderId: z.string(), revenue: z.number() }), onViolation: "flag", routeFrom: "api" } },
  destinations: {
    meta: metaCapi({ pixelId, connection: "meta-main", purposes: ["marketing"],
                     events: { "Order Completed": { as: "Purchase", path: "both" } } }),
    posthog: posthog({ connection: "posthog", purposes: ["analytics"] }),
  },
  identity: { limits: { user_id: 1, email: 5, anonymous_id: 100 }, blocklist: ["test@example.com"] },
});
```

Stored form: `config_versions.body` is canonical JSON (keys sorted, no
functions), the same document `olanva pull` prints as JSON. Helpers in the
TS file compile to it: `z.object(...)` becomes JSON Schema, `tcf({...})`
becomes `{ "adapter": "tcf", "map": {...} }`, `metaCapi({...})` becomes
`{ "module": "meta", ... }`.

```
{ "v": 1,
  "plan":         { "<event>": { "routeFrom"?: "<source name>", "wait"?: "10m", "onViolation"?: "flag" | "block", "properties"?: <JSON Schema> },
                    "*": { "unplanned": "allow" | "flag" | "block" } },
  "destinations": { "<key>": { "module": "webhook", "connection"?: "<name>", "settings": {...}, "purposes": [...], "enabled": true,
                               "events"?: { "<event>" | "*": { "path"?: "server" | "browser" | "both", "as"?: "...", "fields"?: [...] } } } },
  "consent":      { "purposes": [...], "adapter": <adapter>, "gpc": { "deny": [...] } },
  "identity":     { "purpose": "analytics", "clickIds": { "purpose": "marketing", "param"?: "<fallback gclid param>" },
                    "limits": { "email": 5 }, "priority": ["user_id", "email"], "blocklist": ["shared@shop.example"],
                    "traits": { "<trait>": ["<source name, first wins>"] } },
  "rules":        { "<rule id>": { "event": "<planned event>", "enabled": true, "trigger": <trigger>, "properties": { "<name>": <extractor> } } },
  "rollups":      { "<event>": ["<property>", ...up to 3] },
  "audiences":    { "<key>": { "name": "Lapsed buyers", "rule": <rule>, "destinations": ["<destination key>"] } },
  "traitQueries": { "<key>": { "warehouse": "<destination key>", "sql": "select email, ltv from ...", "match": "email", "every": "1d" } } }
```

An audience rule (D25) is one of:

```
{ "all": [<rule>, ...] }   { "any": [<rule>, ...] }   { "not": <rule> }
{ "trait": "plan", "op": "equals" | "in" | "contains" | "exists" | "gt" | "gte" | "lt" | "lte" | "before" | "after", "value"?: ... }
{ "trait": "signed_up", "op": "withinDays" | "olderThanDays", "days": 30 }
{ "event": "Order Completed", "days": 90, "count"?: { "atLeast": 2 } | { "atMost": 0 }, "valueSum"?: { "over": 100 },
  "where"?: { "<rollup property>": "<value>" } }
{ "audience": "<key>" }
```

An event condition with neither `count` nor `valueSum` means at least once.
`days` is at most the lookback (`OLANVA_ROLLUP_DAYS`, 90 by default). `where`
names only properties under `rollups` for that event, and counts events from
the publish that promoted them. An audience may name another only without a
cycle. A trait value that is not a number or date fails that comparison
rather than the audience. A trait query reads its warehouse read-only, at
most 100,000 rows and 60 seconds a run. Its first column is an identifier of
type `match`, the rest are traits.

A codeless rule (D24) has one trigger and any number of extractors:

```
{ "on": "page", "url": <url match> }
{ "on": "click" | "visible", "selector": "<css>", "url"?: <url match> }
{ "on": "submit", "selector": "<css>", "url"?: <url match>, "identify"?: { "field": "<field name>", "kind": "email" | "phone" } }
{ "on": "dataLayer", "event": "<dataLayer event name>" }
<url match>: { "path"?: { "op": "equals" | "prefix" | "contains", "value": "/p/" }, "query"?: { "param": "...", "value"?: "..." }, "regex"?: "..." }

{ "from": "url", "part": "href" | "path" | "host" | "hash" }   { "from": "query", "param": "utm_campaign" }
{ "from": "text", "selector"?: "<css>", "number"?: true }      { "from": "attribute", "name": "data-sku", "selector"?: "<css>", "number"?: true }
{ "from": "dataLayer", "key": "ecommerce.value" }              { "from": "constant", "value": "footer" }
```

An extractor with no `selector` reads the element the trigger saw. No selector
may name an input, textarea, select or option, and no extractor reads the
`value` attribute. The SDK also skips any extractor that lands on a form
field, and reads text without form fields or editable regions (B161). The
event carries `context.rule`, the rule's id, so health counts its fires
(B164). The rule's event must be in the plan, checked on publish.

A page rule reads the page once it settles (parsed, then quiet for 150ms,
2 seconds at most), or when the visitor leaves first. A page is its address
without the fragment: jumping to an anchor is not a new page, and neither
is a history call that keeps the address. A site that routes by fragment
needs a click or dataLayer rule.

A plan schema is an object schema using only `type`, `properties`,
`required`, `additionalProperties`, `items`, `enum`, `const`, `anyOf`,
`format` (email, uri, date-time, date, uuid), the numeric and length bounds,
`title`, `description` and `$schema`. No `$ref`, and no `pattern`, since a
regex would run in the collector. A draft with anything else is refused.
`unplanned` applies to `track` names only (B61) and defaults to `allow`.

`necessary` is always granted and never listed. A destination may declare
only purposes in `consent.purposes`. With no `consent` item the purposes are
`analytics`, `marketing` and `personalization`, none granted, and GPC denies
`marketing`. An adapter maps what the CMP reports to purposes:

```
{ "adapter": "tcf",       "map": { "<purpose>": [<TCF purpose ids>] } }        all listed ids consented
{ "adapter": "gpp",       "map": { "<purpose>": [<TCF purpose ids>] }, "optOut": [...] }
{ "adapter": "gcm",       "map": { "<purpose>": ["analytics_storage", ...] } }   all listed signals granted
{ "adapter": "onetrust",  "map": { "<purpose>": ["C0002", ...] } }              all listed groups active
{ "adapter": "cookiebot", "map": { "<purpose>": ["statistics", ...] } }         all listed categories given
{ "adapter": "api" }                       the site calls olanva.consent([...purposes])
{ "adapter": "none", "granted": [...] }    no banner, these purposes always granted
```

GPP uses its EU TCF section through `map`. A US section's opt-out of sale,
sharing or targeted advertising denies the purposes in `optOut`.

A destination with no `events` gets every event on its module's default
path. An item is one entry under `plan`, `destinations`, `consent`,
`identity`, `rules`, `rollups`, `audiences` or `traitQueries`. An audience
that syncs to an ads destination is protected (D23). Approval hashes (D23) and partial publish (B152) work on items:
the hash is SHA-256 of the item's canonical JSON with its key.

Sources are not versioned. Their keys, secrets, auth mode and origins live
in the `sources` table and change at once, by an owner (B123). Config refers
to a source by name (`routeFrom`). `olanva pull` lists sources for
reference and `olanva push` ignores them.

On publish the collector stores the version, assembles each browser
source's bundle from catalogue modules (D16) and serves it at `/v1/sdk.js`.
The bundle also names the hidden form fields the workspace's CRM sources
read the visitor's id from (B202). The SDK fills them on focus and submit,
only with the identity purpose granted and only with a lasting id.
Collectors and workers poll for the published version every 10 seconds. Each
event records the config version it was routed under.

## Console

A Vite single page app (D28) served by `api`, over the admin API. Every screen is backed by an admin
API route, and roles are checked there (D19).

- **Destinations**: catalogue, connect (OAuth or token), standard event
  defaults with overrides, delivery path per event, purposes.
- **Draft bar**: always visible while a draft exists, with its diff,
  preview (D20), test and publish.
- **Health**: per destination counts that add up, skip reasons in plain
  words, match signal coverage, alerts.
- **Events**: live tail and search by event id, order id or identifier,
  with every delivery's payload and vendor response.
- **Consent**: CMP adapter, purpose map, which destinations each purpose
  unlocks.
- **History**: versions, diffs, rollback, audit log.
- **Sources** (under Settings): sites, servers and connected apps. A
  connected app's page shows its webhook address, last good webhook, what
  it received and turned away per day with reasons, and its settings (B189).
  A CRM read on a schedule shows its last good read and why the last one
  failed. `GET /api/v1/source-catalogue` lists the connectors. One that runs
  on the sites (kind `page`, D60) shows which sites and how many it counted
  in 30 days, and can be removed (B340).
- **Import** (under Settings): a CSV file, each column mapped to an id,
  an identifier, a trait, a property, the time, the event name or a
  consent purpose. `POST /w/:ws/imports/preview` maps the first 100 rows
  with their issues and the plan's verdicts. `POST /w/:ws/imports` with
  `confirmed: true` queues every row as the collector would, into a file
  source (module `csv`), and records the import (B188).
- **Privacy** (owners and privacy users): erase a person or export what
  is held on them, by any one identifier, and each request's outcome per
  destination. `POST /w/:ws/privacy/requests` queues one for the worker.
  `GET /w/:ws/privacy/requests/:id/file` hands an export over once (B90,
  B92, B94). A request keeps no identifier once done. One a stopped worker
  left running is taken again after 15 minutes. An export not fetched in 7
  days is thrown away.
- **Tracking plan** marks event properties and traits personal, kept
  sealed in the raw log (B93).
- **Warehouse** destinations (D34) show their loading in place of rules:
  the newest hour loaded, files waiting or given up, events loaded and left
  out, the last error, and a form to load an hour range again (B106).
- **Audiences** (D25): each audience in words, its members and when they
  were counted, and per destination the vendor's own status and figures
  and the last sync (B115). The builder takes all or any of conditions on
  events, traits and other audiences, each of which may be negated, and
  counts members and how many have an email or phone before saving
  (B114). The same page lists the properties events are counted by and
  the trait queries with their last run (B113). An audience destination
  lists the audiences synced to it in place of rules, and an engagement
  tool's also the events chosen for it (B213).

## Destination module

```ts
export default defineDestination({
  name: "meta",
  settings: z.object({ pixelId: z.string(), token: secret() }),
  map(event, settings, overrides) -> VendorPayload | null,   // pure, shared by both parts
  validate(payload) -> Issue[],                               // required fields, types, formats
  maxEventAge: "7d",                                          // oldest event the vendor accepts
  testMode?: { kind: "test_event_code" | "validation_endpoint" | "validate_only" | "marked" },  // marked: the live endpoint, flagged as a test
  hashed: [{ path: "user_data.em", kind: "email" }, ...],      // normalised and hashed by the platform (D14)
  filter?(event, settings) -> boolean,                          // false skips with reason `filter`
  purposes: ["marketing"],                                      // what a new destination needs by default
  match?: { clickIds, cookies, profile?: { clickWindowMs, ids } }, // what a connector event borrows from its profile (B185)
  app?: { account(settings), write(payload), only(payload, values) }, // an app that is also a source (B187)
  server: { batchSize: 1000, send(batch, settings, { test? }) -> Result[] },
  erase?(identifiers, settings) -> { status: requested | confirmed | failed, ref? },   // B90. Absent means not offered (B92)
  erasureStatus?(ref, settings) -> same,                        // a requested one, polled hourly
  browser?: { load(settings), consent(allowed, settings), send(payload, settings) },
});
```

A warehouse (D34) has a `warehouse` part instead of `server` and `browser`,
and no rules: the router never makes deliveries for it. It also answers a
trait query, read-only.

An ad audience (D25) has an `audience` part instead, and is never routed:

```ts
audience: {
  mode: "delta" | "replace",          // replace sends the whole list each sync
  batchSize: 10000,
  keys: [{ kind: "email" }, { kind: "phone_digits" }],   // normalised and hashed per vendor (D14)
  create(name, settings) -> { id },    // finds a list of that name first
  add(id, members, settings), remove(id, members, settings), replace?(id, members, settings),
  status?(id, settings) -> { status, size?, matchRate?, detail },  // as the vendor reports them (B115)
  plain?: true,                        // an engagement tool (D29): keys sent as normalised values, not hashed
  traits?(settings) -> string[],       // the traits members carry, as the destination's settings choose (B190)
}
```

A member is `{ email?, phone?, user_id?, traits? }`. The ledger
(`audience_sent`) keeps what the vendor's remove needs: the hashes for an ad
platform, the values for an engagement tool, and a digest of the traits
sent, so a changed trait is a delta. An erasure deletes an engagement
tool's ledger rows as it asks the tool to delete the person.

A plugin (D30) is a packed package whose `package.json` has an `olanva`
field, read from the file before it is kept and shown to the admin
(B201):

```ts
olanva: { kit: "^0.1.0", updates?: "https://github.com/acme/x/releases/latest/download/x.tgz", modules: [{ kind: "destination" | "source", name, title, hosts: ["api.acme.example"], purposes: ["analytics"], hostSettings?: ["url"], personal?: true, browser?: "dist/acme.js" }] }
```

Its entry exports `olanva = { destinations?: [...], sources?: [...] }`,
each a module of this contract or the source contract, and nothing it does
not declare. A built-in under `integrations/` has the same field and export,
and the built-in catalogues are read from them (D37). The api keeps
the file in `plugin_files` with its hash on the plugin's row. The api,
ingest and worker check the plugins table at start and every few seconds
after. Each opens the file in a sealed engine with Olanva's own kit and zod (D42,
`packages/plugins/src/sealed`), refuses one whose hash differs from the row's, and
swaps the catalogue in one step: new modules in with the declared purposes, removed
ones out, and their engines closed. In the catalogue is a stand-in for each module,
whose functions ask the engine and whose requests go out through Olanva. A plugin never takes a built-in module's name. Only what the
admin turned on is loaded: destinations with `send`, sources with `bring`. Without
`script` a destination runs from the server only, and one with no server part isn't
loaded.

An engagement tool also takes the events its destination's `events` names,
and no others (B213). Its module has a `server` part fed by `map` like any
destination, and asks delivery for the profile's email, phone and user id on
every event (`match.profile.always`). `skip(event, settings)` names why an
event cannot go, such as no email, and a send result of `{ ok: true,
skipped }` records a person the tool does not have as skipped.

```ts
warehouse: {
  columns(settings) -> { [table]: { [column]: "text" | "number" | "boolean" | "timestamp" } },
  create(table, columns, settings), add(table, columns, settings),
  write(table, columns, rows, { upsert }, settings),   // keyed by id, a present key skipped or replaced
  remove(table, column, values, settings),             // erasure
}
```

Every event table has `id`, `person_key`, `source_id`, `received_at`,
`timestamp`, `anonymous_id`, `user_id`, `context_*`, then by type: `event`
and `event_text` (`tracks` and each event's own table, which adds its
properties), the traits (`identifies`, `groups` with `group_id`), `name`
and the properties (`pages`, `screens`), `previous_id` (`aliases`). A
property or trait named like a fixed column gets `properties_` or `traits_`.
`profiles` has `id`, `merged_into`, `created_at`, `updated_at`, `user_id`,
`identifiers` (JSON text) and the traits.

`map` is pure and synchronous, so both paths share it. It never hashes. The
platform runs map, then normalises and hashes the `hashed` paths, then
`validate`, in the worker, in preview and in test sends alike. A browser
part hashes the same paths with Web Crypto before the pixel sees them, so a
hashed field is hashed on both paths (B46). `load` runs once, when the first
event the destination may have arrives (B51). `consent` runs on every
answer for a loaded part, so a pixel's own automatic events stop on a
withdrawal (B55).

Each module ships fixtures: input events and the exact vendor payload
expected. The module test suite runs `map` against them. Nothing calls the
vendor in tests.

## Postgres tables

```
drafts(workspace_id, base_version, body, authors)                     # one per workspace, authors per item
config_versions(workspace_id, version, body, kind, author, published_at, changes)
auth.*                                                                 # Better Auth: user, session, account, verification
members(workspace_id, user_id, role, approver, until)                  # D19, role per workspace. Written here, read from access
workspace_groups(id, name), group_members(group_id, user_id, role, approver, until)   # B306, the whole instance's, no row policy. workspaces.group_id names one
group_directory(group_id, name, role, approver)                       # B310, the company directory's groups in a group
directory_people(user_id, groups, until)                              # B310, as last signed in
access(workspace_id, user_id, role, approver, until, group_id, by_directory)   # D49, a view: who may be in which workspace now
api_keys(id, workspace_id, user_id, name, hash, last4, created_at, last_used_at)   # acts as its user
connections(workspace_id, name, module, secrets, hints)                # sealed with OLANVA_SECRET_KEY
audit_log(id, workspace_id, actor, action, target, at, detail)
workspaces(id, name, approvals)                                        # off | all | protected
approvals(id, workspace_id, approver, items, at)                       # D23, item hashes seen
sources.module, .connection, .settings                                # a connector source (D27)
source_state(source_id, cursor, last_run_at, running_until, last_ok_at, last_error, last_error_at)   # D27, B183, B189. running_until is a pull's lease
imports(id, workspace_id, source_id, actor, file, spec, rows, imported, skipped)   # B188, B59, with the consent the file declared
destination_values(workspace_id, destination, key, values)          # B187, what was last written to an app's record
source_records(source_id, record, consent)                            # B59, a pulled record's last consent fields, so only a change counts
source_days(source_id, day, received, rejected, suppressed)           # B189, B91
warehouse_files(destination, key, status, rows, report, attempts, next_at, error)   # D34, one per raw log object
warehouse_state(destination, since, scanned_through, profiles_at, lease_until)       # D34
source_rejections(source_id, reason, count, last_seen_at, sample)     # B180, B189. No sample of an unsigned request
alert_rules.kind silence, .source                                     # B189, nothing from the source for the window
profile_click_ids(profile_id, type, value, captured_at)               # D27, latest per type
rollups(profile_id, event, day, dims, count, value_sum)               # D25, track events
audience_state(audience, evaluated_at, size, lease_until)               # D25, rules live in config
audience_members(audience, profile_id, joined_at, left_at)              # left_at set when a member leaves
audience_syncs(audience, destination, list_id, last_sync_at, reconciled_at, vendor_status, last_error, lease_until)
audience_sent(audience, destination, profile_id, keys)                  # D25, the hashes the vendor holds
trait_query_state(query, last_run_at, rows, matched, last_error)       # B113
checklist(item, satisfied_at, last_seen_at)                           # D26
plugins(package, kind, version, integrity, modules, allowed, enabled, link, newer, checked_at, trouble, workspaces, blocked, installed_by)  # D30, for the whole instance, so no workspace and no row policy. allowed what an admin turned on for this version (D42), newer a version found where its updates are (D43), trouble why it was last stopped, workspaces the ids that may use it or null for all (B245), blocked the index's reason (D37)
plugin_versions(package, integrity, version, modules, allowed, link, body, installed_by, installed_at, replaced_at)  # D43, the last three before
alerts(id, destination, rule, raised_at, cleared_at)
security_log(id, at, actor, action, target, ip, detail)                # B300, the whole instance's, so no workspace and no row policy
log_stream(id, url, header, secret, security_id, audit_id, last_sent_at, last_error, next_at)   # B314, one row, where both logs go
sign_in_tries(key, count, started_at)                                # B297, by address and account, hashed
instance_settings(key, value, updated_by, updated_at)                # B298, such as asking everyone for a second step
ad_costs(workspace_id, source_id, day, campaign_id, campaign, platform, channel, spend, currency, clicks, impressions)  # B257
ad_splits(workspace_id, source_id, day, platform, campaign_id, group_id, group, ad_id, ad, spend, currency, clicks, impressions)  # B382, within ad_costs and never added up for it
fx_rates(currency, day, per_eur) # D39, the same for everyone, never changed once written
workspace_rates(workspace_id, currency, since, worth, in_currency) # D39, wins over fx_rates
summaries(workspace_id, emails, webhook, chat, day, hour, tz, next_at, asked, last_sent_at, last_result)  # B254, one per workspace. webhook is sealed
ingest_queue(id, event_id, source_id, received_at, body, locked_until)    # until the router takes it
events(id, event_id, source_id, received_at, type, name, anonymous_id, user_id, config_version, body)   # routed events
deliveries(event_id, destination, path, status, attempts, next_at, last_error, skip_reason,
           payload, response, config_version)   # one row per event id, destination and path (B27)
visits(id, person, at, until, source, medium, campaign, click, host, landed, said, held)   # D47, written as events are routed
profiles(id, created_at, seq, merged_into, updated_at)   # seq orders "older" within a batch. updated_at on any identifier, trait or merge (B104)
identifiers(type, value, profile_id, first_seen, last_seen)
refused_links(a_type, a_value, b_type, b_value, reason, first_event_id, count, last_seen_at)   # B72, once per pair
traits(profile_id, name, value, source, at)
profile_consent(profile_id, purpose, granted, source, at)   # D31
identifier_keys(hash, id, key)           # D12, one per identifier by idHash(type, value), deleted on erasure
suppressions(hash, type, request_id, created_at)   # B90, an erased person's identifiers, hashed
privacy_requests(id, kind, type, value, actor, status, report, file)   # B90, B94. value and file cleared when done with
violations(event, rule, day, action, message, count, sample, last_seen_at)   # B63, per day
tagger_sessions(user_id, source_id, origin, mode, token_hash, secret_hash, expires_at)   # B163, B167
```

## Raw log

`s3://<bucket>/raw/ws=<workspace>/src=<source>/dt=<yyyy-mm-dd>/hr=<hh>/<collector>-<seq>.ndjson.gz`

One line per accepted event, as received plus enrichment, in a versioned
envelope fixed from step 1 so step 9 changes values, not the format:

```
{ "v": 1, "ws": "<workspace>", "src": "<source>", "rcv": "<received at>", "id": "<event id>",
  "anchor": { "type": "<identifier type>", "value": "<idHash(type, value)>" },
  "pii": { "enc": "aes-256-gcm", "kid": "<key id>", "iv": "...", "ct": "..." },
  "event": { ...the event with the pii paths removed } }
```

Personal fields are lifted out of `event` by path and sealed with the
anchor's key (D12): AES-256-GCM, a fresh IV per line, the workspace and
event id as associated data, the tag at the end of `ct`. The paths are
`anonymousId`, `userId`, `context.externalIds`, `context.clickIds`,
`context.cookies`, `traits.email`, `traits.phone`,
`traits.name`, `traits.firstName`, `traits.lastName`, `traits.address`,
the same under `context.traits`, and `context.ip`, plus what the plan
marks `personal` (an event's own entry for its properties, the `*` entry
for every event). A line with no personal fields keeps
`{ "enc": "none", "data": {} }`, as lines from before step 9 do with
their fields in the clear.

The anchor is the identifier the router resolves the event by, the first
in D13's order, else the day (type `day`) for an event with only a
page-scoped id. Its value is a hash, so the line names nobody. A reader merges the fields back when the key exists and
leaves the paths out when erasure deleted it. Blocked events are kept too.
Day partitions older than `OLANVA_RAW_RETENTION_DAYS` (90) are deleted by
their `dt=`, the day received (B95).

## Router order

The collector has already dropped events with a suppressed identifier on
them, attached the plan verdict and written the raw log.

1. Plan: the collector never queues an event the plan blocks (D15), so the
   router never sees one. Range replay checks the current plan again (B60).
2. Suppression: drop events carrying a suppressed identifier, queued
   before the erasure (B91). An erasure deletes the person's identifiers, so
   the graph cannot lead back to them.
3. Identity: resolve identifiers to a profile, apply merge rules (D13). The
   identifiers are the anonymous id (never a page-scoped one), the user id,
   `traits.email` and `traits.phone` (or `context.traits`), normalised as
   D14 hashes them, and `context.externalIds` for a CRM's own types.
   Properties never link. An event without the identity purpose, or with a
   page-scoped id, links nothing: it only finds a profile its other
   identifiers already have, to record a consent choice.
4. Profile: write traits from `identify` (and `group` as `group.<name>`),
   the explicit consent choice (D31), the latest click id of each kind, and
   the event's daily rollup (D25). Times are the event's own, never later
   than it arrived. A repeated event id does nothing.
5. Fan out: for each destination, check purposes against the event's consent
   (the profile's, for an event no browser collected, B58), the event
   filter, the delivery path and the `routeFrom` rule (B27), then create a
   delivery or a skip.

One router at a time works on a workspace (a transaction advisory lock), so
two batches whose events share identifiers never deadlock. A merge keeps
the profile created first, moves identifiers, traits (by B75), consent and
click ids (the latest) and rollups (summed), points every absorbed id
straight at the survivor, and queues a `Profile Merged` track event
(`properties.profileId`, `properties.mergedProfileId`) under the survivor's
user id or an anonymous id. It goes only to destinations whose `events`
name it, and never to the raw log. A rollup counts an event id once
(`events.counted` marks the copy it counted), so a browser and server pair
(D8) is one order whichever copy links.

When a known visitor's banner answer changes, `/v1/consent` queues a
`consent` record for their old anonymous id before a denial clears
`ol_id`. The router applies it to the profile the id already has and sends
it nowhere (D31).

Admin API: `GET /api/v1/w/:ws/profiles?<type>=<value>` and
`/profiles/:id` (an absorbed id answers with the survivor) return the
identifiers, traits with source and time, consent, click ids and the links
refused for its identifiers (B72, B74, B76).

## Accounts

Better Auth signs users in (email and password with an optional second step,
or a company's own OpenID Connect, D46) and marks
instance admins through its admin plugin. Its tables live in the `auth`
schema, created by `setup`. Workspace roles are Olanva's own `members`
table, with `approver` as a flag beside the role (D19): Better Auth's
organization roles do not combine, so "marketer and approver" could not pass
one check. Workspace ids stay UUIDs for D8.

The first instance admin comes from the CLI on the server, so a stranger who
finds a new console first cannot claim it:

```
docker compose run --rm setup cli admin create --email me@shop.example
```

It prints a one-time password, which its user replaces under Change
password. From then on an instance admin adds users from Accounts, or Settings, People,
each with a one-time password shown once. API keys
are made in the console by any member, carry that member's role, and are what
`olanva pull`, `push`, `replay` and `doctor` use against the admin API
(`OLANVA_API_URL`, `OLANVA_API_KEY`). `workspace create`, `source create`
and `tail` stay operator commands over `DATABASE_URL`.

## Environment

```
DATABASE_URL              Postgres, as a user that can create tables and roles (setup)
S3_ENDPOINT, S3_BUCKET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
OLANVA_SECRET_KEY             32 random bytes, base64. Encrypts vendor credentials (D19). setup, api and worker refuse to start without it.
                          ingest reads connector signing secrets with it, and refuses connector webhooks without it
OLANVA_AUTH_SECRET            signs console sessions
OLANVA_PUBLIC_URL             where the console is reached, for links in emails and install pages
OLANVA_COLLECTOR_URL          optional. The collector's address, filled into the install page's recipes
COMPOSE_PROFILES, OLANVA_HOSTS   the bundled Caddy and the addresses it serves both parts on (D67). deploy/install.sh writes them
OLANVA_SMTP_URL, OLANVA_MAIL_FROM optional. Alerts and invites by email. Without them the console says email is off
OLANVA_EVENT_RETENTION_DAYS   default 90. Performance and Journeys go back this far (D38)
OLANVA_RAW_RETENTION_DAYS     default 90, the raw log's day partitions (B95)
OLANVA_ROLLUP_DAYS            default 90, the audience lookback (D25)
OLANVA_TRUSTED_PROXIES        proxies whose X-Forwarded-For the collector believes: CIDRs, comma separated, or "all"
                          behind a platform proxy (Vercel, Netlify). Default: loopback and private ranges
OLANVA_SSO_ISSUER, OLANVA_SSO_CLIENT_ID, OLANVA_SSO_CLIENT_SECRET   optional, together. The company's OpenID Connect sign-in (D46)
OLANVA_SSO_NAME, OLANVA_SSO_ONLY, OLANVA_SSO_SIGN_UP   its button's name, whether passwords are off, whether it makes accounts
OLANVA_SSO_GROUPS_CLAIM, OLANVA_SSO_SCOPES   default groups, and none. Where the token lists directory groups (D50)
OLANVA_SESSION_HOURS          default 168
OLANVA_METRICS_TOKEN          optional. Opens /metrics on the api (B304)
OLANVA_SOURCE_LIMIT           optional. Events a second for one source on each collector (B303)
OLANVA_DB_POOL                default 10, connections each process opens
OLANVA_DRAIN_MS               default 0, how long a stopping process still takes requests (B295)
OLANVA_PLUGIN_DIR             default ./plugins. Where each process keeps its plugins' scripts for the sites (D30)
OLANVA_PLUGIN_INDEX           default unset, no index. The URL or file of the compiled plugin index (index/dist/index.json) the api lists and blocks from, read every 45 seconds (D37)
```

Losing `OLANVA_SECRET_KEY` makes saved vendor credentials unreadable. They must
then be pasted again. Nothing else depends on it.

## Deployment

```
deploy/compose.yaml   postgres, rustfs, setup, ingest, api, worker
```

The image's entrypoint takes a role: `setup` (migrate the database, create
the bucket, then exit), `ingest`, `api`, `worker`, or `cli <args>`. Upgrades
run `setup` before the new roles start.

`events` and `deliveries` (with the payload sent and the vendor's response,
B34) are kept for `OLANVA_EVENT_RETENTION_DAYS`, 90 by default. The raw log is
the long term record. Both index `anonymous_id` and `user_id` so erasure
(step 9) can find a person's rows.

Every table above carries `workspace_id` and has a row-level security
policy (D22), put there by `ol_isolate`, save those marked as the whole instance's. Ingest, api and worker scale horizontally. Workers coordinate
only through Postgres locks and leases (D45).
