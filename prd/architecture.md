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
packages/db/            Drizzle schema, migrations, connection   @fluxwren/db
packages/ids/           UUIDv7 and the derived event id (D8), no dependencies, any runtime
packages/testkit/       test helpers: a migrated database and a bucket per test file
packages/browser/       browser SDK                          @fluxwren/browser
packages/server/        server SDK, request context bridge   @fluxwren/server
packages/destinations/  one folder per destination module    @fluxwren/destination-<name>
packages/sources/       one folder per source connector      @fluxwren/sources
packages/channels/      email, SMS, WhatsApp channel modules @fluxwren/channel-<name>
packages/config/        defineConfig, config schema, build   @fluxwren/config
packages/cli/           fluxwren init | workspace | source | pull | push | types | tail | replay | erase | export | doctor
apps/ingest/            Hono: collector, receipts, source webhooks
apps/api/               Hono: admin API, Better Auth, serves the console build
apps/worker/            router, delivery workers, pg-boss jobs (pulls, audiences, syncs, alerts)
apps/console/           Vite SPA: editor, drafts, approvals, preview, test, health, setup checklist
e2e/                    Playwright (Chromium, Firefox, WebKit) against a page and collector on one origin
packages/recipes/       own-origin proxy snippets per platform, and the tag
deploy/                 compose.yaml, one-click host templates
```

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
POST /v1/consent        the page's consent answer. Sets fw_consent, and fw_id once identity is granted (D5)
POST /v1/tagger/session { token } from a console link, swapped once for a session secret (B167)
POST /v1/tagger/rules   with the secret: the draft's rules and planned event names (B163)
GET  /v1/tagger.js      test on URL and the tagger, loaded in place of the client during a session
```

Extensions under `context`:

```
context.consent   { purposes: string[], signals: { tcf?, gpp?, gcm?, gpc?, cmp? }, pending?: true }
context.ephemeral true when anonymousId is page scoped, before or without the identity purpose (B5)
context.session   { id, startedAt }
context.clickIds  { gclid?, gbraid?, wbraid?, fbclid?, ttclid?, msclkid?, li_fat_id? }
context.clickSeen { <click id>: <ms when first seen> }, for Meta's fbc (B47)
context.cookies   { _fbp?, _fbc?, _ttp?, _ga?, "_ga_<id>"?, _gcl_aw? }
context.ip, context.userAgent
context.rule      the codeless rule that emitted the event (B164)
```

The collector fills `ip`, `userAgent`, `cookies`, `clickIds` and
`clickSeen` on browser events from the request, as `fromRequest` does for a
backend (B20). The IP comes from `X-Forwarded-For` past the hops
`FW_TRUSTED_PROXIES` names, since the collector always sits behind the
site's own path (D4).

```
```

Server sources authenticate with the write key and a secret in a basic auth
header, or the write key alone when the source sets `auth: "writeKey"` for
Segment library compatibility (D3). Browser sources send the write key only
and are bound to the origins the config allows.

## Browser SDK

- Loaded from the own-origin path as one bundle the collector assembles on publish (D16).
- Holds a queue in memory and in `localStorage`. Flushes on 10 events, 2
  seconds, or `pagehide` (via `sendBeacon` or `fetch` with `keepalive`).
- Sends the CMP's answer to `/v1/consent` as soon as it arrives on each
  page, and again on every change. The response sets `fw_consent`, sets or
  refreshes `fw_id` once identity is granted, and returns the anonymous id
  and session the page then uses (D5).
- Sends click ids from the landing URL to the collector, which keeps them in
  `fw_id`. Reads `gclid` and a fallback param the user configures, since
  Safari strips the first.
- Waits for consent. Events before the answer wait in page memory and leave
  once it arrives, with the answer attached. They all reach the collector,
  and the router gates them per destination (D11).
- Runs the browser part of each destination the event's path includes, with
  the same `map` output and event id.
- Opened from a console link with `#fw-tagger=<token>`, it moves the token
  to `sessionStorage`, strips the fragment, and loads `tagger.js` in place
  of the client. Nothing is sent from that tab until the session ends.
  Test on URL runs the draft's rules through the same engine with a
  recorder. The tagger hands a picked rule to the console in the console
  URL's fragment, where the signed-in editor adds it to the draft (D24).

## Server SDK

```ts
import { createFluxwren } from "@fluxwren/server";

const fluxwren = createFluxwren({
  endpoint: "https://collector.internal", writeKey, secret, workspaceId,
  ip: { header: "x-forwarded-for", trusted: ["10.0.0.0/8"] },  // or trusted: "all" behind a platform proxy
});
const ctx = fluxwren.fromRequest(req);  // anonymous id, session, consent, click ids, vendor cookies, ip, ua
await ctx.track("Order Completed", { orderId, revenue }, { dedupKey: orderId });  // same id as the browser's (D8)
await fluxwren.flush();  // before a serverless handler returns
```

`fromRequest` takes a Fetch `Request` or a Node `IncomingMessage`. The client
IP comes from the configured header only when the peer is trusted, walking
`X-Forwarded-For` from the right past trusted hops (B21). A Fetch `Request`
has no peer address, so pass `{ remoteAddress }` or use `trusted: "all"`.

- `fromRequest` reads `fw_id`, `fw_consent` and the vendor cookies from
  the request, and the client IP from a trusted proxy header list.
- With no request, events need an explicit `userId` or `anonymousId` and an
  explicit consent state, or the router treats them as `necessary` only.
- Batches and retries like the browser SDK. Works in Node, Bun, Deno and edge
  runtimes through `fetch`.

## Cookies

Set by the collector from step 4 (D5), read by the server SDK from step 2.
Both are `1.` then base64url of JSON, so a later version can change the
shape. They hold identifiers and choices, not credentials, so they are not
signed.

```
fw_id       { a: anonymousId, s: { id, st: startedAtMs, at: lastSeenMs }, c: { gclid: { v, t: capturedAtMs }, ... } }
fw_consent  { p: [granted purposes], t: decidedAtMs, cv: configVersion }
```

## Config

The console edits config as a draft and publishes versions (D7). This is the
same config as a file, as `fluxwren pull` writes it and `fluxwren push` reads it.
Credentials appear only as connection names. `fluxwren pull` never writes a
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
functions), the same document `fluxwren pull` prints as JSON. Helpers in the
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
`days` is at most the lookback (`FW_ROLLUP_DAYS`, 90 by default). `where`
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
{ "adapter": "api" }                       the site calls fluxwren.consent([...purposes])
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
to a source by name (`routeFrom`). `fluxwren pull` lists sources for
reference and `fluxwren push` ignores them.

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
  failed. `GET /api/v1/source-catalogue` lists the connectors.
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
  lists the audiences synced to it in place of rules.

## Destination module

```ts
export default defineDestination({
  name: "meta",
  settings: z.object({ pixelId: z.string(), token: secret() }),
  map(event, settings, overrides) -> VendorPayload | null,   // pure, shared by both parts
  validate(payload) -> Issue[],                               // required fields, types, formats
  maxEventAge: "7d",                                          // oldest event the vendor accepts
  testMode?: { kind: "test_event_code" | "validation_endpoint" | "validate_only" },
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

## Activation (D29)

Config adds three sections. Secrets live in connections, as for
destinations.

```ts
channels: {
  mail: { module: "resend", connection: "resend", settings: { from: "Shop <hi@shop.example>", replyTo?: "..." } },
  sms: { module: "twilio", connection: "twilio", settings: { from: "+15005550006" } },
},
messaging: {
  timezone: "Europe/London",                     // when a profile has no timezone trait
  quietHours: { from: "21:00", to: "08:00" },    // marketing sends only
  cap: { email: { sends: 3, days: 7 } },         // marketing sends per profile and channel
  doubleOptIn: { email: true },
},
flows: {
  "cart-left": {
    name: "Cart left", kind: "marketing",        // or transactional, which skips subscription, quiet hours and cap
    trigger: { event: "Checkout Started", where?: Condition }
           | { audience: "cart-left", on: "joined" | "left" }
           | { trait: "plan" },                  // any change of the trait's value
    steps: [                                     // at most 5, run in order, no branches
      { wait: { days?: 1, hours?: 2, minutes?: 30 } },          // at most 30 days in all
      { check: AudienceRule },                   // stop the run when false
      { send: { channel: "mail", subject: "{{first_name|there}}, your cart", html: "...", text: "..." } },
      { send: { channel: "wa", template: { name: "cart_v2", language: "en", variables: ["first_name|there"] } } },
      { set: { trait: "nudged", value: true } },
      { webhook: { url: "https://...", connection?: "..." } },
    ],
  },
},
```

A template takes `{{trait}}` and `{{trait|default}}` and nothing else.
Values are escaped for HTML. A trait with no value and no default skips the
send with reason `missing trait`.

A channel module has the destination module's shape for settings, secrets,
`check` and `guide`, plus:

```ts
{
  channel: "email" | "sms" | "whatsapp",
  send(message, settings, ctx) -> { providerId },   // throws Refused (the provider said no),
                                                    // Retry (it said not now) or anything else (unknown)
  idempotent?: true,                    // takes our send id as a key, so an unknown outcome may be retried
  webhook?: { verify(req, settings), map(body) -> ChannelEvent[] },   // delivery, engagement, opt-outs
  templates?(settings, ctx) -> { name, language, status, variables }[],   // WhatsApp (B196)
}
```

**Subscriptions.** A server source records one with
`POST /v1/subscriptions` (`{ userId | anonymousId | email | phone, channel,
status, source }`), and so does the console's profile screen. It queues a
`subscription` record the router applies to the profile, as a consent
record is (D31). With `messaging.doubleOptIn` on for the channel, a
`subscribed` arrives as `pending` and a confirm message goes out through
the channel. Its link, signed as an unsubscribe link is, makes it
`subscribed`. Each change queues a `Subscribed` or `Unsubscribed` event
with its source.

**Runs.** The router starts runs in the same transaction that routes the
event (router order step 6), so a run starts once per trigger occurrence
(B191): `flow_runs` is unique on flow, profile and trigger key (the event
id, the audience join or leave time, or the trait's new value and time). An
audience trigger starts runs when `evaluateAudiences` records the join or
leave. The worker's flow loop takes due runs (`next_at <= now`) with skip
locked, runs one step each, and sets the next step's time. A run of a
paused flow waits, and a resumed flow carries on from each run's step
(B198). A run of a flow unpublished or with fewer steps than its step
number ends `stopped`.

**Sends (B192 to B194).** Before a send step calls the provider, in order:
the profile's subscription to the channel (marketing only), the address's
suppression, quiet hours in the profile's time zone (the `timezone` trait,
which the browser SDK fills from the device when the profile has none,
else `messaging.timezone`, else UTC), and the cap. A skip writes the
reason. A delay moves `next_at` to the end of quiet hours. Then the worker
commits the ledger row (`sends`, unique on run and step) as `sending`, and
only then calls the provider. A provider id makes it `sent`. Refused makes
it `failed`. Retry puts it back for a later attempt. Anything else, a
timeout included, makes it `unknown` and is never sent again, unless the
module is idempotent. A provider webhook moves a send on by its provider id.

**Opt-outs (B195, B200).** Every marketing email carries an unsubscribe
link and the `List-Unsubscribe` and `List-Unsubscribe-Post` headers, both
naming `/v1/unsubscribe/<token>` on the collector. The token is an HMAC of
workspace, profile, channel and send under the instance key. A GET shows a
page with one button. Only the POST unsubscribes, so mail scanners that
fetch links change nothing. An SMS STOP, a WhatsApp opt-out and a provider's
unsubscribe event arrive by the channel's webhook. Each writes the
subscription as `unsubscribed` with its source and queues an
`Unsubscribed` event. A hard bounce or a complaint suppresses the address
for marketing on that channel.

**Webhooks (B199).** A channel's provider calls
`/v1/channels/<channel id>/webhook` on the collector, where the channel id
is a stable id the console makes with the channel. The module verifies the
request against its secrets and the public collector URL, then maps it to
events (`Email Delivered`, `Email Opened`, `Email Bounced`, `Message Read`)
whose id is the provider's message id and event type, so a repeat is the
same event. The collector answers 200 once the events are queued, and 5xx
on its own fault, never 4xx, as Postmark drops a webhook on a 4xx. The
router finds the profile through the send's provider id.

## Postgres tables

```
drafts(workspace_id, base_version, body, authors)                     # one per workspace, authors per item
config_versions(workspace_id, version, body, kind, author, published_at, changes)
auth.*                                                                 # Better Auth: user, session, account, verification
members(workspace_id, user_id, role, approver)                         # D19, role per workspace
api_keys(id, workspace_id, user_id, name, hash, last4, created_at, last_used_at)   # acts as its user
connections(workspace_id, name, module, secrets, hints)                # sealed with FW_SECRET_KEY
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
subscriptions(profile_id, channel, status, source, changed_at)        # D29, status subscribed | pending | unsubscribed
suppressions(channel, address, reason, at)                            # B200, an address, as bounces and complaints name one
flow_state(flow, paused_at)                                           # B198, outside config so a pause needs no publish
flow_runs(id, flow, profile_id, trigger_key, step, next_at, status)   # unique per flow, profile and trigger key (B191)
sends(id, run_id, step, profile_id, channel, address, provider_id, status, reason, attempts, at)   # ledger, unique per run and step (B194)
channel_hooks(id, channel)                                            # the stable id in a channel's webhook URL
plugins(package, version, integrity, enabled_browser, hosts, purposes) # D30
alerts(id, destination, rule, raised_at, cleared_at)
ingest_queue(id, event_id, source_id, received_at, body, locked_until)    # until the router takes it
events(id, event_id, source_id, received_at, type, name, anonymous_id, user_id, config_version, body)   # routed events
deliveries(event_id, destination, path, status, attempts, next_at, last_error, skip_reason,
           payload, response, config_version)   # one row per event id, destination and path (B27)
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
Day partitions older than `FW_RAW_RETENTION_DAYS` (90) are deleted by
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
6. Flows: start a run for each published flow whose trigger the event or a
   trait change meets (D29).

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
`fw_id`. The router applies it to the profile the id already has and sends
it nowhere (D31).

Admin API: `GET /api/v1/w/:ws/profiles?<type>=<value>` and
`/profiles/:id` (an absorbed id answers with the survivor) return the
identifiers, traits with source and time, consent, click ids and the links
refused for its identifiers (B72, B74, B76).

## Accounts

Better Auth signs users in (email and password, OIDC later) and marks
instance admins through its admin plugin. Its tables live in the `auth`
schema, created by `setup`. Workspace roles are Fluxwren's own `members`
table, with `approver` as a flag beside the role (D19): Better Auth's
organization roles do not combine, so "marketer and approver" could not pass
one check. Workspace ids stay UUIDs for D8.

The first instance admin comes from the CLI on the server, so a stranger who
finds a new console first cannot claim it:

```
docker compose run --rm setup cli admin create --email me@shop.example
```

It prints a one-time password, which its user replaces under Change
password. From then on an instance admin adds users from Settings, People,
each with a one-time password shown once. API keys
are made in the console by any member, carry that member's role, and are what
`fluxwren pull`, `push`, `replay` and `doctor` use against the admin API
(`FLUXWREN_API_URL`, `FLUXWREN_API_KEY`). `workspace create`, `source create`
and `tail` stay operator commands over `DATABASE_URL`.

## Environment

```
DATABASE_URL              Postgres, as a user that can create tables and roles (setup)
S3_ENDPOINT, S3_BUCKET, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
FW_SECRET_KEY             32 random bytes, base64. Encrypts vendor credentials (D19). setup, api and worker refuse to start without it.
                          ingest reads connector signing secrets with it, and refuses connector webhooks without it
FW_AUTH_SECRET            signs console sessions
FW_PUBLIC_URL             where the console is reached, for links in emails and install pages
FW_COLLECTOR_URL          optional. The collector's address, filled into the install page's recipes
FW_SMTP_URL, FW_MAIL_FROM optional. Alerts and invites by email. Without them the console says email is off
FW_EVENT_RETENTION_DAYS   default 30
FW_RAW_RETENTION_DAYS     default 90, the raw log's day partitions (B95)
FW_ROLLUP_DAYS            default 90, the audience lookback (D25)
FW_TRUSTED_PROXIES        proxies whose X-Forwarded-For the collector believes: CIDRs, comma separated, or "all"
                          behind a platform proxy (Vercel, Netlify). Default: loopback and private ranges
```

Losing `FW_SECRET_KEY` makes saved vendor credentials unreadable. They must
then be pasted again. Nothing else depends on it.

## Deployment

```
deploy/compose.yaml   postgres, rustfs, setup, ingest, api, worker
```

The image's entrypoint takes a role: `setup` (migrate the database, create
the bucket, then exit), `ingest`, `api`, `worker`, or `cli <args>`. Upgrades
run `setup` before the new roles start.

`events` and `deliveries` (with the payload sent and the vendor's response,
B34) are kept for `FW_EVENT_RETENTION_DAYS`, 30 by default. The raw log is
the long term record. Both index `anonymous_id` and `user_id` so erasure
(step 9) can find a person's rows.

Every table above carries `workspace_id` and has a row-level security
policy (D22). Ingest, api and worker scale horizontally. Workers coordinate
only through Postgres row locks and pg-boss.
