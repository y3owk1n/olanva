# Decisions

Each entry: the choice, then why. Reopen one only with new information.
D2 and D9 are defaults the owner has not confirmed yet.

## D1. Self-hosted open source first, Apache-2.0

SDKs, collector, router, destinations and console ship under Apache-2.0.
Users host it themselves. A hosted product may come later, when the product
is ready (D36). Until then hosting must be easy: one image, Docker
Compose, one-click templates for common hosts, and a guide per host. Why:
confirmed by the owner. The gap in
`prd/research.md` is an open source project that does collection, delivery,
consent and profiles together. RudderStack and Snowplow left that space when
they changed licence. Apache over MIT for the patent grant. The risk is
someone reselling it as a service. Owner's call.

## D2. TypeScript everywhere

Browser SDK, server SDK, collector, router, workers, destination modules and
console share one language and one repo. Why: a destination's mapping must
run in the browser for its tag and on the server for its API, and give the
same payload in both (D6). Edge runtimes run JS. One language keeps the event
types shared end to end. The cost is raw throughput against Go, which the
targets in `prd/product.md` do not need.

## D3. Segment-compatible wire format, with extensions

`identify`, `track`, `page`, `screen`, `group`, `alias` with Segment's common
fields. Extensions live under `context` (`consent`, `clickIds`, `cookies`,
`session`) and are ignored by Segment-shaped consumers. Why: analytics.js
users switch by changing the endpoint and the key. Segment's server libraries
send only the write key, so they work against a server source set to
`auth: "writeKey"`, which belongs on a private network. Destinations written
against the Segment spec map with little change.

## D4. Collect on a path of the site's own origin

The browser loads the SDK from and posts events to `https://site.com/<path>/`,
for example `/_e/` (the default, with no brand in it). The site's own server or edge forwards that path to the
collector. A CNAME subdomain pointing at a hosted collector is not supported
as the main recipe. Why: WebKit caps cookies set through third-party CNAME
cloaking or third-party IP cloaking at 7 days, blocklists match vendor
domains and script names, and Safari 27 reportedly adds IP checks. A path on
the real origin, served by the real origin's infrastructure, meets none of
these. Recipes ship for Next.js, nginx, Caddy, Cloudflare Workers, Vercel and
Netlify.

Hosted site builders (Shopify, Webflow, Wix, Squarespace) cannot forward a
path, so a browser source may instead name a collect host, a subdomain of
its own site such as `collect.shop.com`, whose DNS points at the collector.
The SDK loads from it and posts there with cookies. The collector answers
CORS only on that host and only for the source's own origins, and sets
`ol_id` and `ol_consent` for the parent domain, so the site's own server
still reads them. The cost is the one above: Safari keeps cookies set by a
subdomain that resolves elsewhere for 7 days, so a visitor who returns after
a week is new, and blocklists can learn the host. The console offers it only
as the way in for a site that cannot forward a path.

## D5. Cookies are set by the server, and the identity cookie waits for consent

The collector sets two cookies on the site's origin, both `HttpOnly`,
`Secure`, `SameSite=Lax`.

- `ol_id` holds the anonymous id, the session and captured click ids. 400
  day max age (Chrome's ceiling), refreshed on every response. Set only once
  the identity purpose (`identity.purpose`, default `analytics`) is granted.
  Until then, and when it is denied, events carry a page-scoped anonymous id
  marked `ephemeral` and no cookie is written. Click ids are written into it
  only when the click id purpose (default `marketing`) is granted too. Before
  that the SDK holds them in page memory, attaches them if consent arrives on
  the same page, and loses them on navigation.
- `ol_consent` holds the granted purposes, when they were granted and the
  config version. Written on every response that carries a consent change.
  Storing the choice itself is strictly necessary.

The SDK learns the values from the collector's responses, not from
`document.cookie`. The server SDK reads both cookies from the request.

The collector mints the id in `ol_id` when identity is first granted. It is
never the page-scoped id that events used before, so events sent while
denied cannot be joined to it. Events tracked before the CMP answers wait in
page memory, not `localStorage`, since writing them to the device first
would be storage the visitor has not agreed to. The page sends every answer
on its own request (`/v1/consent`), so a withdrawal reaches `ol_consent`,
and so `fromRequest`, even when no event follows.

Why: Safari deletes script-written storage after 7 days without interaction
and caps it at 24 hours after link decoration. Server-set cookies on the real
origin are not script-writeable storage. A persistent id is itself storage
that needs consent under ePrivacy, so it waits for the purpose.

## D6. A destination is one module with a shared mapping

A destination module exports a pure `map(event, settings)` that returns the
vendor payload, a `server` part that sends batches, and an optional `browser`
part that loads or calls the vendor on the page. Both parts use the same
`map`. Why: the payload a vendor gets must not depend on which path sent it,
or dedup and reporting drift. A pure function also makes each module testable
with fixtures and no network.

## D7. The console is the editor. Config is versioned as draft and publish

Sources, destinations, mappings, delivery paths, the consent map, the
tracking plan and audiences are edited in the console as a draft. Publishing
makes the draft a new config version with an author, a time and a diff, and
the collector and workers pick it up within 60 seconds. Rollback publishes
an earlier version again. Engineers who want git review use `olanva pull` to
write the published config to a file and `olanva push` to turn a file into a
draft, which still needs a publish. Why: the marketer is the primary user
and a change must not wait on a deploy. Versions, diffs and rollback give the
safety git gave, inside the tool the marketer already uses.

## D8. One event id, generated where the event starts

The SDK that first creates an event sets `messageId`, a UUIDv7. Every
destination gets that id as its dedup key (`event_id` for Meta and TikTok,
`transaction_id` where a vendor uses it for dedup).

When the browser and the backend both report the same business event, they
agree on the id one of two ways. Either both pass a `dedupKey` (an order id,
say) and each SDK derives the event id as a UUIDv5 of the workspace id,
the event name and the key, with no coordination. The UUIDv5 name is the
UTF-8 bytes of the event name, a NUL byte, then the key, so every SDK in
every language derives the same id. Or the page passes its
event id to the backend in the `x-ol-event-id` header and the backend
reuses it.

Both copies then reach the collector. Deliveries are unique per event id and
destination, and a plan entry's `routeFrom` names which source's copy feeds
the server deliveries, usually the backend's, which knows the real revenue
(B27).

Why: dual-path dedup only works when both paths agree on the id. A derived id
covers the common case where the browser and a webhook fire independently.
UUIDv7 sorts by time, which helps the log.

## D9. Postgres for queue, profiles and state. Object storage for the raw log

The ingest queue and delivery jobs are Postgres tables read with
`FOR UPDATE SKIP LOCKED`. Profiles, identity graph and delivery status live
in Postgres too. Every accepted event is also written to an S3-compatible
bucket as gzipped NDJSON in hourly partitions. Why: one database to run is
the right weight for the first users. The queue sits behind an interface so a
Kafka or Redpanda adapter can replace it when volume needs it. The raw log is
the replay source and the warehouse loader's input, and storage is cheap.

## D10. Delivery is at-least-once with per destination batching

The collector returns 200 only after the event is durable in the queue.
Workers batch per destination up to the vendor's limit, retry with
exponential backoff and jitter for 24 hours on retryable errors, and move the
event to the dead letter queue after that or on a permanent error. Why:
exactly-once to third parties is not possible. Vendor dedup keys (D8) absorb
the duplicates retries cause.

## D11. Consent is a set of purposes carried on the event

Purposes are names (`necessary`, `analytics`, `marketing`,
`personalization`, plus any the user adds). Each destination declares the
purposes it needs. CMP adapters turn TCF, GPP, Google consent mode and vendor
CMP state into purposes. GPC maps to a denial of `marketing` by default. The
event carries the purposes granted when it was collected, and the router
checks them per destination. Why: a CMP's categories differ by vendor and by
law, so the mapping must be data the user owns. Carrying consent on the event
makes server events as gated as browser ones and gives an audit trail.

The page sends every event to the collector with the answer attached, and
the router decides per destination. The page decides alike only for the
browser parts it runs. Events from a denying visitor carry an ephemeral id
and no cookie. Why: the page knows only its browser destinations, and the
raw log, the setup checklist and replay need every event with its consent.

The CMP's own signals (the TC string, the GPP string, consent mode state)
ride on browser events only. `ol_consent` keeps the purposes and nothing
else, so server events built with `fromRequest` carry purposes and GPC.
Server modules that need a vendor consent field derive it from purposes
(B56). Why: a TC or GPP string can run to kilobytes, and a cookie sent on
every request to the site is the wrong place for it.

## D12. Personal fields in the raw log are encrypted per identifier

The collector writes the raw log before any profile exists, so it keys on
what the event already has. Personal fields (email, phone, name, address,
IP, the user and anonymous ids, click ids, vendor cookies, a CRM's ids, and
what the tracking plan marks) are encrypted with the key of the event's
anchor: the identifier the router resolves the event by (D13), so on a
shared device a line belongs to the person its event does. An event naming
nobody, with only a page-scoped id, shares its workspace's key for the day,
as no erasure could find it. The line names the anchor by hash only. Keys live in Postgres, one
per identifier, keyed by the same hash. Erasure deletes the keys of every
identifier in the profile. Suppression, keys and the graph share one
normalising function, so a person found once is found everywhere. Why: the
raw log is append-only and
rewriting files for each erasure request does not scale. Crypto-shredding
makes the old lines unreadable for that person without touching them.

## D13. Identity is a deterministic graph with explicit merge rules

Identifiers are typed (`anonymous_id`, `user_id`, `email`, `phone`, plus
custom types). An event that carries two identifiers links them. Profiles are
connected components of that graph, bounded by rules: a priority order, a
maximum count per type per profile (`user_id` 1, `email` 5,
`anonymous_id` 100 by default, `phone` 5, a CRM's own type 1) and a
blocklist, which always holds the placeholders forms send (`null`,
`undefined`, `unknown`, `test@example.com` and the like). A merge counts the
identifiers of both profiles together. A link that would break a rule is
recorded once per pair and refused, and the event resolves to the profile of
its highest priority identifier, which gets a profile of its own if the
link was refused. Why: overmerging is the failure CDPs fear most and the
hardest to undo. Refusing and recording keeps it visible.

The rules only say what joins by itself. A likeness, such as the same name, is
shown to a person and never acted on. A person can join two profiles past any
limit and take one apart. A split goes through the kept events again: each goes
to its highest priority identifier, as when it came, and moves what it counted
and taught. What is older than the kept events can't be told apart and stays
with the first. The two are then kept apart, or the next event on a shared
device would join them again.

## D14. Hashing is done by the platform, per vendor rules

Destinations receive personal fields normalised and SHA-256 hashed in the
form each vendor documents (lowercase and trim email, E.164 phone). Cookies,
click ids, IP and user agent pass unhashed where the vendor asks for that.
Why: each vendor's rules differ slightly and teams get them wrong. Raw
personal data then never leaves the deployment for an ad platform.

Until profiles arrive (step 7), the email and phone for matching come from
the event itself: `traits` on an identify, `context.traits`, then
`properties`. The browser SDK does not keep traits between pages. Backends
usually know the customer at a conversion, so server events carry them.
Ephemeral anonymous ids are never sent as a vendor's external id.

## D15. Tracking plan validation happens at the collector

The collector validates each event and attaches the verdict. An event that
breaks the plan is flagged, or blocked, per event and per rule as the config
says. A blocked event still goes to the raw log, so it can be replayed once
the plan or the code is fixed, and the router never routes it. Violations
show in the console with the offending payload. Why: bad data is cheapest to
catch where it enters. Accept and flag is the default so a deploy mismatch
does not lose revenue events.

## D16. Browser destination code is assembled from the catalogue, never pasted in

The browser bundle contains the SDK and the browser parts of the destinations
the published config uses. The collector assembles it on publish from
catalogue modules and serves it at `/v1/sdk.js` through the own-origin path,
so adding a destination needs no site deploy. There is no way to paste
arbitrary script. A vendor tag that must
load from the vendor's own URL goes through the own-origin path when the
vendor supports proxying, as Google tag gateway does. When it does not (the
Meta and TikTok pixels are the likely cases), the module loads it from the
vendor's host and declares that host. The console lists the CSP entries the
published bundle needs, and the SDK reports CSP violations so the console can
say which host the site still blocks (B133). Why: everything that runs on the
page is a reviewed module, and the CSP stays short and known.

Assembly needs no bundler at runtime. Each module's browser part is built
with the package into one script that registers itself on a global
(`__ol_parts[name]`). The collector serves the prebuilt parts the source's
published destinations use, then the SDK core with the source's settings and
browser destinations filled in, as one response with a content hash ETag.

## D17. The platform builds only the vendor ids a vendor documents

The Meta module builds `fbc` as `fb.1.<first seen ms>.<fbclid>` from a
captured `fbclid` when no `_fbc` cookie exists, which Meta's docs allow. It
does not make up `_fbp`, GA `client_id` or GA `session_id`, and sends
`external_id` (the hashed anonymous id and user id) for Meta matching
instead. GA4 defaults to the `browser` path, with gtag served through the
own-origin path, and server deliveries go out only for events that carry GA
cookies. Why: Google says not to generate a `session_id` on the server, since
it starts a server-only session with no source or medium. An id the vendor
did not issue risks rejected or misattributed events.

## D18. A standard event vocabulary with default mappings

The catalogue defines standard events, starting from Segment's e-commerce and
B2B names (`Product Viewed`, `Product Added`, `Checkout Started`,
`Order Completed`, `Signed Up`, `Lead Created`, and so on) and their
properties (`value`, `currency`, `products[]`, `order_id`). Every destination
module ships a default mapping from each standard event to the vendor's own
standard event. A marketer only edits a mapping to change a default. Why:
mapping `Purchase` by hand in five tools is where most errors come from. One
vocabulary, mapped once by the module author and covered by fixtures, is
correct by default.

## D19. Console accounts, roles, secrets and connections

Console users sign in with email and password or OIDC. An install has
instance admins, who create workspaces and install plugins. Each user has a
role per workspace (D22): `owner` (users, sources, settings, everything),
`marketer` (destinations, mappings, codeless rules, consent map, audiences,
publish when approvals allow, replay), `privacy` (erasure and
export), `viewer` (read only). `approver` is a permission an owner grants to
any owner or marketer. The admin API enforces roles, not just the UI. Vendor
credentials are encrypted at rest with a key from the environment and are
never returned after saving. Self-hosted, a marketer pastes a token once,
with a guided panel per vendor: Meta's and TikTok's Events Managers each
generate an access token for their server API, and Google needs a service
account or OAuth client that the admin registers once at install. One-click
OAuth needs apps registered with each vendor, so it arrives with a hosted
mode (D36). Every change,
publish, rollback, replay and erasure goes to an audit log. Why: editing in
the console moves trust from git into the product, so the product must carry
identity, permissions and history itself.

## D20. Preview, then vendor test, then publish

Preview runs the draft's `map` over the last 100 matching events in the
events table (kept 30 days, so the console needs no raw log access) and
shows, per changed destination, the payload under the published config and
under the draft, side by side. Nothing is sent. D6's pure `map` makes this
cheap. Test sends chosen events through the vendor's own test facility:
Meta and TikTok `test_event_code`, the GA4 validation server
(`/debug/mp/collect`), Google Data Manager `validateOnly`. Test sends use new
event ids, never real ones, so a test cannot claim a real event's dedup slot.
The console shows the vendor's answer and notes that some vendors may still
count test events. A destination without a test facility says so. Why:
correctness first means a marketer sees the effect of a change before any
real data moves.

## D21. Mapping overrides are a closed, declarative shape

A marketer changes a default mapping only through these parts, per event per
destination.

- `as`: the vendor event name.
- Field rules: `to` a vendor field, `from` an event path or a constant.
- Transforms, from a fixed list: `lowercase`, `uppercase`, `trim`,
  `multiply`, `divide`, `round`, `toNumber`, `toString`, `default` (when
  missing), `join`, `pick` (an item field from `products[]`).
- Conditions, `when`: a property `equals`, `in`, `exists` or `missing`. On an
  event rule it decides whether the event is sent (skip reason `condition`).
  On a field rule it decides whether that field is set.

`as` and an event rule's `when` hold on both paths, the page checking the same
condition. Field rules set server payload fields, after the module's `map` and
before hashing, so a field they fill is hashed like any other. A page tag takes
vendor calls rather than a payload, so field rules do not reach it.

No code. Every destination module also exports `validate(payload)`, which
checks the vendor's required fields, types and formats (ISO 4217 currency,
numeric value, hashed email shape). Preview runs it, publish warns on it, and
the worker refuses to send a payload that fails it (B135, B136). Why: a
closed shape can be checked, diffed and previewed. Free code cannot, and a
wrong value once sent stays in the vendor's reports.

## D22. Workspaces partition everything

An install holds one or more workspaces, one per site, brand or client. The
workspace id is on every table, every write key, every raw log path
(`raw/ws=<id>/...`), every identifier key and suppression, and is the
namespace of D8's derived event ids. Postgres row-level security keyed on
the request's workspace backs the application's own filtering, so a missed
filter cannot leak another workspace's data. Profiles never merge across
workspaces. Users have a role per workspace. Why: agencies and multi-brand
teams run several sites, and mixing their customers would be the worst
possible bug. Putting the id in from step 1 avoids a migration of every
table later. This is not the multi-tenancy a hosted mode needs (D36), which also
isolates compute and secrets between customers.

## D23. Approvals bind to exact draft content

Approvals are a workspace setting: off, on for every draft, or on for drafts
that touch protected items (ad destinations, conversion events, the consent
map). A workspace has one shared draft, and publish can take a chosen
subset of its items so an unfinished flow never blocks an urgent fix. An
approval records a hash of the items it covers. Any edit to them voids it,
and the author cannot approve their own change.
Publishing checks that the draft's base version is still the published one.
Rollback to an earlier published version is exempt and audited, so a bad
change can be stopped without waiting for a second person. Why: a wrong
conversion value cannot be undone in the vendor, so a second pair of eyes
pays for itself, but it must never block stopping the damage.

## D24. Codeless events are declarative rules, never code

A marketer defines an event with a trigger and extractors.

- Triggers: page URL match (path, query, regex), click on a selector, form
  submit on a selector, element becoming visible, `dataLayer` event name.
- Extractors: URL parts, query params, element text, element attributes,
  `dataLayer` keys, constants. Never input values.
- The rule emits a planned event, and the tracking plan validates it like
  any other.

Rules ship in the bundle on publish (D16) and go through draft, preview,
test on URL and approval. The visual tagger and test on URL both run on the
live site, because a console frame cannot inspect another origin and many
sites refuse framing. The console opens them with a link that works once
for 10 minutes. Its token is random and stored hashed, like install links,
since the collector holds no signing key. It sits in the URL fragment,
which reaches no server, and the page swaps it at once for a session secret
kept in the tab. Each call checks the clock, the page's origin and that the
user can still edit. The session only reads the draft's rules and planned
event names. The tagger highlights elements, warns about unstable selectors
(generated class names) and never writes: a picked rule opens the console,
where the signed-in editor adds it to the draft. A token that can write
would have needed a second draft writer outside the api. A form rule may name
one email or phone field as its identify field (B161), the one input value a
rule can read, so a lead form can link the visitor to the CRM record. Rules fire forward only. There is no autocapture to define events
against history. Why: marketers need events without a ticket, but arbitrary
script is the tag manager failure mode, and capturing every click and input
to allow retroactive events collects data nobody consented to. Purchases
should still come from the server, and the console says so (B166).

## D25. Audiences run on rollups and a closed rule shape

From step 7 the router keeps, per profile, a daily rollup per event name:
count and value sum, for the configured lookback (default 90 days). Rules
combine, with and, or and not:

- trait conditions (`equals`, `in`, `contains`, `exists`, number and date
  comparisons),
- event conditions (did or did not do an event at least N times, or with a
  value sum over X, within the last N days, filtered by up to 3 event
  properties the marketer promotes to rollup dimensions),
- membership in another audience.

Rules, promoted properties and audiences live in config, so they are drafted,
approved and published like the rest (D7). Membership is recomputed in full
by one SQL query per audience every 5 minutes, which covers both a new event
and a window running out, and the builder's preview runs the same query.
Sync is add and remove deltas, at most 10,000 members per request (Meta and
Google's limit). Each sync sends only members holding every purpose the
destination needs, granted explicitly, as for warehouses (D34). What was
sent is kept per member as the vendor's hashes, so a removal works after
the person's identifiers are erased, and a changed email removes the old
hash. The daily reconcile sends every member again and removes anything
the ledger holds that is no longer a member. It never empties a list, as a
live campaign uses it. TikTok takes files, so its module replaces the whole
list each sync, and TikTok refuses a list under 1,000. The console shows each vendor's own
reported status and match figures and does not hard-code a minimum size,
since vendors disagree and change it (Google states 100 members). Google
syncs carry Customer Match terms acceptance and consent fields, Meta needs
its Custom Audience terms accepted. Erasure, suppression or a consent loss
removes the member at the next sync. Why: audiences need event history the
raw log cannot answer quickly, and a small rollup answers the questions
marketers ask without becoming a warehouse. A closed shape can be previewed
and approved like everything else.

## D26. First run is a checklist verified by traffic

Each workspace starts with a checklist split into engineer and marketer
halves. Items tick themselves from what the collector and router observe,
never by hand (B170). Engineer items come with a share link to an install
page that fills in the workspace's keys and the snippet for the detected
platform, so the marketer can hand the install over without copying
anything. `olanva doctor` runs the same checks from the CLI. Why: a
checklist ticked by hand lies. One that reads traffic tells the marketer the
install is actually working, which is the first correctness promise they
meet.

## D27. Source connectors: webhook, pull and file

A source connector is a catalogue module, the mirror of a destination
module: `verify` (webhook signature), `pull(cursor)` (incremental fetch),
and a pure `map(record) -> Event[]` with fixtures. Its secrets live in a
connection (D32). A vendor that is both a source and a destination (a CRM)
uses one connection for both. A connector event's id comes from a key the
vendor gives (an order id, a delivery id, a record id with its change
stamp), so a retry or a second read is the same event. Its events go through
the collector's own path (dedup, plan check, raw log). Three kinds:

- **Webhook**: the vendor calls `/v1/hooks/<source id>`. Shopify, Stripe,
  Typeform, generic signed webhooks. Shopify's order id (the number, as
  text) is a shared key, so the storefront sends the same number as its
  `dedupKey`. Stripe's one-time checkouts become events keyed by their
  invoice when they have one, and a subscription's payments, its first
  included, come only as `invoice.paid`, so no payment counts twice.
  Amounts are read in the currency's own units (zero and three decimal
  currencies included).
- **Pull**: a scheduled job fetches records changed since the stored cursor.
  HubSpot and Salesforce. Webhooks or Salesforce change events can be added
  later as a speed-up, but pull is the self-hosted default because HubSpot
  registers webhooks per app and Salesforce streams over gRPC.
  The worker pulls each source every five minutes, one worker at a time
  (a lease). Each page is kept with its cursor in one transaction, so a
  failure resumes after the last page kept. The cursor is the newest change
  read, less five minutes, because search lags writes. Records read again
  give the same event ids, which the collector drops (B7). A first pull
  reads only what changed since the source was connected, and a stage
  counts only when entered after that, so connecting fires nothing old.
  A deal's events belong to its first contact. A deal with no contact is
  rejected and listed. Salesforce reads leads, contacts and opportunities
  by `SystemModstamp` with client credentials, the org id as the account.
  A lead's id is typed `salesforce_lead_id` and a contact's `salesforce_id`,
  as a CRM id type is one per person, and a converted lead names its
  contact so the two join. An opportunity's stage event is dated by
  `LastStageChangeDate` and belongs to its primary contact.
- **File**: CSV upload with column mapping, preview and validation. A row's
  id column is its dedupKey, else a hash of the row, so the same file
  imported twice in a day makes no repeats. Numbers in property columns
  become numbers unless they start with a zero. At most 100,000 rows a
  file.

CRM records become `identify` calls with email, phone and a typed CRM id
(`hubspot_id`, `salesforce_id`), and configured stage changes become events.
A CRM record joins the web visitor in one of three ways, in order of
preference: the engineer calls `identify` on form submit, a codeless form
rule names its identify field (D24), or the SDK fills a hidden form field
with the anonymous id and the CRM stores it (B202). Forms embedded in another
origin's iframe can use only the last, through the form vendor's own hidden
field support.
The profile keeps the last click id of each type with its capture time, so a
CRM conversion weeks later can carry it (B185). At delivery, an event from a
connected app borrows from its profile what the ad module asks for: the
click id last seen inside the vendor's click window before the event
happened, and the email, phone or lead id it lacks. Preview shows the same.
Each connector event carries its app (`context.connector`: name, title,
whether it is a CRM, and for a pull the account read). The collector strips
that key from every other source's events, so a site cannot claim to be a
CRM. It is not Segment's `context.app`, which any SDK may send. A destination that is also
an app reads the account its own credentials reach (HubSpot's portal id)
and skips an event from that same account with reason `own account`, so two
HubSpot portals can still feed each other. A write to an app's record sends
only the values that differ from what Olanva last wrote there, and one
that changes nothing is skipped with reason `unchanged`. Vendors are judged
by when an event happened, not when it arrived, as Meta refuses a whole
request for one event older than 7 days.
Why: marketers already have their customers and conversions in other tools.
Bringing them in, and sending CRM outcomes back to ad platforms, is where a
CDP pays for itself.

## D28. Stack

- **Language and runtime**: TypeScript on the current Node LTS (D2).
- **Monorepo**: pnpm workspaces and Turborepo.
- **HTTP**: Hono for `ingest` (collector) and `api` (admin API). Hono runs on
  Node, Bun and Workers, so an edge collector, if one is built (D36), reuses the code.
- **Console**: React single-page app with Vite, TanStack Router and TanStack
  Query, styled with shadcn/ui and Tailwind. Built to static files and
  served by the `api` role. Charts with shadcn charts, tables with TanStack
  Table, forms with React Hook Form and zod.
- **Auth**: Better Auth inside the `api` role. Email and password, OIDC and
  SAML through its SSO plugin, workspaces through its organization plugin
  with custom roles, and API keys for the CLI scoped to a workspace.
- **Database**: Postgres with Drizzle for schema, queries and migrations,
  and row-level security per D22.
- **Jobs**: delivery and ingest queues are Olanva's own tables with
  `SKIP LOCKED` (D9), because per-destination batching needs them. Scheduled
  work (pulls, audience evaluation, syncs, alerts, retention) runs on
  pg-boss.
- **Validation**: zod on the server and in config. The browser SDK uses no
  zod, to stay under its size budget.
- **Build**: tsdown for packages. The browser bundle is assembled on publish
  by joining prebuilt, minified module files with the source's settings, so
  the collector needs no bundler at runtime.
- **Tests**: Vitest for modules, fixtures and services. Playwright for the
  console journeys and for the browser SDK in Chromium, Firefox and WebKit.
- **Operations**: pino logs, OpenTelemetry traces, a Prometheus metrics
  endpoint.

Why not Next.js for the console: it is an app behind a login with no public
pages to render. The admin API must be a separate HTTP API anyway, because
the CLI and role checks (B123) run against it. A static SPA served by that
API is one process, one port and one origin for auth cookies, which keeps
self-hosting simple. Next.js fits a public website and docs later.

## D29. Activation: sync to the engagement tool the team uses

Marketers act on segments through their engagement tool. Audiences, traits
and chosen events go to it as a destination (Klaviyo, Customer.io, Braze,
Mailchimp, Brevo, or Dittofeed, which is MIT and self-hostable). The tool
owns templates, journeys, deliverability and opt-outs. Olanva sends no
message itself.

An audience synced to an engagement tool is that tool's own idea of a group
(a Klaviyo list, a Customer.io manual segment, a Mailchimp tag, a Brevo
list), or a boolean attribute per audience where the tool has no list API
that takes people (Braze, Dittofeed). The destination's chosen traits are
set on the same people. A sync never makes someone marketable: it creates a
person only where the tool has a state that is not subscribed (Klaviyo with
no consent, Mailchimp `transactional`), or with no address to message
(Dittofeed, keyed by user id). Elsewhere it updates people the tool already
has, and says how many it skipped. No trait is sent under a name the tool
keeps for subscription.

An event chosen for the tool goes to it as the tool's own event on the
person, so a journey there can start from it. It is routed like any event,
by the destination's purposes, and only the events the destination names
go. As with a sync, it never makes anyone the tool can message: Klaviyo
makes a profile with no consent, Braze runs in update-only mode, Mailchimp
and Brevo skip a person they lack, and Customer.io and Dittofeed get events
by user id, which makes no address.

Why: most teams already pay for an engagement tool, and feeding it clean
segments and events is the cheapest win. Sending email, SMS and WhatsApp
well (deliverability, opt-out law, quiet hours, templates, provider
webhooks) is a product of its own. Built-in flows and channels were
specified and cut for that reason. A team with no tool can self-host
Dittofeed beside Olanva.

## D30. Plugins are catalogue modules an admin installs

Sources and destinations share one module contract and one catalogue. The catalogue ships with the core modules. An admin can install
more from files that hold a module, and a marketer can then use
them like any other. Its code runs sealed, with the
permissions it asked for and an admin allowed (D42), and a script for the site needs
a separate admin switch. Why: nobody can build every integration, and a public
module contract lets the community and the marketer's own engineers add the tool the
team uses.

Distribution: Postgres keeps each plugin's file with its hash (D40). Every
container reads it at start and whenever the set
changes, and refuses a file whose hash differs, so all replicas run the same
code. A change needs no restart: each process checks the set every few
seconds (B235).

A plugin installs for the whole instance, as its code runs in processes every
workspace shares, and an admin then chooses which workspaces may use it
(B245). That is a choice of what is offered, not isolation. Each workspace
does not pick its own version: two versions in one process would double the
code to trust and to load, for a difference few need.

## D31. Profiles carry consent for events with no browser

Consent lives on the event (D11) and, from step 7, also on the profile: the
latest explicit choice per purpose with its time and source. The most recent
explicit choice from any source wins, so a withdrawal on one device or in
the CRM applies everywhere from then on. A choice is explicit when the
event's consent has `signals.answered: true`. The SDK's CMP adapters set it
only for an answer the visitor gave (a TCF string, a Consent Mode update, a
closed OneTrust banner, a Cookiebot response, the site's own banner through
`olanva.consent`), never for a default. A server or API caller sets it to
say the choice is the person's. It records the purposes it denies as well
as those it grants, at the time the choice was made: for a browser event
the collector sets `consent.at` from `ol_consent`, so a CMP replaying a
stored answer on a later page never outdates a newer choice made elsewhere.
Giving the same answer again does not move that time, so a withdrawal made
elsewhere stands until the visitor changes their answer. A server or API
caller may send `consent.at` itself, which a CRM source uses for the time an
opt-in changed. A connector field mapped to a purpose (B59) records that
purpose only, under the source's name, dated when the field changed, and
only from a connector source (`context.sourceConsent`). A pulled record's
field counts only when its value changes, and one seen for the first time
is dated at the record's creation, the earliest it can have changed, so an
old CRM opt-in never outdates a newer choice. A CSV import names a consent
column or declares a basis (contract, legitimate interest, consent given
elsewhere) for the purposes it covers. Its choices are dated by a consent
date column, else not at all, so they fill a profile only where nothing
newer is known. An opt-out alone (`Sec-GPC`, a GPP US opt-out) is a choice
too, carried as `signals.optedOut`. It records only those purposes as
denied, since the rest of the state is a default. "No browser context" means
the event carries no consent of its own. Events with no browser context
(sources, CSV rows, server events without a request and audience syncs)
use the profile's consent at routing time. A profile with no record
gets `necessary` only. Source connectors can map a CRM field to a purpose,
and a CSV import must say where its consent comes from. Why: without this, a
CRM deal or a webhook could never reach an ad platform (B50), or would reach
one with no consent at all.

## D32. Connections are write-once

A saved connection never changes. A new secret goes in a new connection,
which can copy the old one's other secrets (`copyFrom`), and the draft
points the destination at it. The swap then shows in the draft's diff, waits
for approval when the destination is protected (B154), and takes effect on
publish (B122). An approval covers the connection's name, and a name always
means the same secrets, so an approval cannot be outlived by a secret
change (B151). A connection the published config or the draft uses cannot
be deleted, and a deleted connection keeps its name, without its secrets, so
the name never means other secrets. Rollback uses the old connection while
it exists, and is refused with the connection named when it was deleted. Why: the runner reads secrets
at send time, so changing one in place would change what live traffic sends
with no publish, no approval and no version to roll back to.

## D33. The raw log keeps the request context the collector adds

The collector writes browser events to the raw log after it fills
`context.ip`, `context.userAgent` and the vendor cookies from the request
(B20), so B2's "unchanged" means unchanged apart from those fields. Why:
replay resends from the raw log (B36), and an ad destination resent without
the visitor's IP and cookies matches fewer people than the first send did.
The client's own fields are never rewritten. A user agent the client sent is
kept.

## D34. Warehouses load from the raw log, through the router's gate

A warehouse destination loads raw log files, not routed deliveries, a file
at a time and each file once unless asked again. Each event passes the same
gate as a replay: nothing of an erased or suppressed person, nothing the
current plan blocks, nothing without the destination's purposes (analytics
by default). Rows are keyed by event id and written so that a key already
present is skipped (Postgres `on conflict do nothing`, BigQuery and
Snowflake `merge`, ClickHouse a lookup of the batch's ids before the insert,
one load per destination at a time). Each row carries `person_key`, the
hash the raw log anchors the event by (D12), so erasure deletes exactly the
rows the router gave that person.

Names come from senders, so they are cleaned: lowercase, anything outside
`a-z0-9_` becomes `_`, at most 63 characters, a leading digit gets `_`.
Names that clean to the same column share it. An event named like a fixed
table gets `_event`. A destination keeps at most 500 event tables and 1,000
columns a table. Past that an event goes to `tracks` only and a new property
is dropped, both counted in the load's report. Types are text, number,
boolean and timestamp. A value whose type differs from its column's goes to
`<column>_<type>` (B101). Objects flatten with `_`, three levels deep.
Arrays and deeper objects are JSON text.

A run reads its due files (up to 50), then writes once per table, as
BigQuery and Snowflake bill each statement. They run every 10 minutes,
the rest every minute. After a write the run deletes the rows of anyone
erased meanwhile. The `profiles` table is written from Postgres, every
profile changed since the last run, upserted by id. As for events, a
profile goes in only with each of the destination's purposes granted. An
absorbed profile's row stays, naming the survivor. A warehouse whose
erasure failed is asked again hourly from the request's hashes and profile
ids, as nothing else of the person is left. ClickHouse keeps the newest row of an
id only after a merge, so its `profiles` is read with `FINAL`. Its event
tables need no `FINAL`, as the loader skips ids already there.

Why: the raw log is the complete record and can be read again (D9), so a
reload fixes a bad load without touching the vendors. Loading through the
gate keeps the warehouse from holding what no other destination may.

## D35. No SDKs beyond the browser and JavaScript server SDKs

Olanva ships the browser SDK and one JavaScript server SDK, and no Python,
Go, iOS, Android or React Native SDK. A backend in another language uses
Segment's server library for it against a source set to `auth: "writeKey"`
(D3), or posts to `/v1/batch` with the write key and secret as Basic auth.
It can send a `dedupKey` as it is, and the collector derives the id of D8
(B286), so B22 holds for any backend.

Mobile apps are not supported yet. They need a source type for a key that
ships inside a public app with no origin to check, and the device to keep the
anonymous id and consent as the browser's cookies do.

Why: each SDK is a codebase to keep in step with the wire format, the id
rules and consent, in a language and toolchain of its own. The marketer's
first job is the website and the shop's server, which the two SDKs cover.
Building mobile when a team asks for it beats maintaining it unused.

## D36. No edge collector or hosted mode yet

The collector runs in the image (D28). At the edge, a recipe forwards the
site's own-origin path to it (D4) for Cloudflare Workers, Vercel and Netlify,
which keeps the first-party path and cookies. There is no hosted
multi-tenant mode.

Why: an edge collector would add only validation and buffering at the edge
while the collector is down, which the browser's queue already covers (B9).
A hosted mode is a business of its own: sign-up, isolating each customer's
compute and secrets, and OAuth apps registered with each vendor (D19). Transforms
are a fixed list (D21), so they need no sandbox. Each waits for a team that
wants Olanva run for them.

## D37. Every integration is a plugin, and one index lists them

Built-in and third-party integrations share one contract, published as
`@olanva/plugin-kit`: the module types, the helpers the built-ins use, the
manifest schema and a contract check. Each built-in is a package under
`integrations/`, one per vendor, with the same `olanva` manifest a plugin
has, and passes the same check. Built-ins stay in this repo, are released and
tested with core, and ship in the image, so a fresh install has every one
with nothing to fetch. Third-party plugins live in their authors' repos.
Why: one contract makes each built-in a reference plugin. Projects keep
first-party integrations in their main repo until they have hundreds and many
maintainers, and a shared community repo puts every review on the core team
(research/plugin-ecosystem.md).

A plugin names the kit versions it works with (`olanva.kit`, a semver
range). The host checks it at lookup and at load. One the running kit does
not satisfy cannot be installed, and an installed one stops loading, with
the reason on the tools page, until it or the host is upgraded. Its
destinations hold their events meanwhile (B129). Manifest fields the host
does not know are ignored, so a newer plugin never breaks an older host on
a field alone.

An index lists plugins. It is one file per plugin in `index/`, compiled to
one JSON file the API fetches from `OLANVA_PLUGIN_INDEX` (unset, no index). An
entry gives the package, title, category, description, owner, repo and where its
newest file is with its hash. It once gave a tier too, which D70 took away. The
index also blocks versions. A blocked version cannot be installed, and an
installed one stops loading on every process with the index's reason. An
index that cannot be reached keeps the last copy and blocks nothing new.
Why: a blocklist the host enforces is how Home Assistant, VS Code and
Obsidian stop a bad version after its first review passed.

Not yet: paid plugins, and a way to upgrade one built-in ahead of a release.

## D38. Olanva shows marketers their own numbers

Earlier versions of this spec said no charts and no funnels, and left them to
the tools Olanva feeds. A marketer who opens the console then sees plumbing:
events, deliveries, violations. The questions they open a tool for are how
sales are doing, where buyers come from and where they are lost. Olanva
already holds the answer, and holds it better than each vendor: every order,
from the server too, tied to one person and to the visits before it.

So the console answers those three, and only those, with fixed views. What
makes the numbers trustworthy is in the rules:

- An order counts once, however many copies arrived (D8). Sales are in the
  currency the workspace reports in, each changed at its own day's rate (D39).
- A visitor is someone who allowed an id. People who did not are not counted as
  visitors, and an order with no visit behind it is shown as not known, never
  spread over the channels.
- A sale's channel is the last visit before it that was not direct, within 30
  days, as marketers know it from GA4. They can switch to the first visit.
- Every number is compared with the same length of time before, up to the same
  moment, and only when events go back that far.

A business that sells to businesses asks the same three questions of a longer
story. Its sale happens in the CRM, weeks after the visit, and to a company
more than a person. So a workspace says how it sells when it is made: online,
through leads and deals, or both, as many do. Each side has its own words,
steps and credit. With both, a marketer switches between them. They are never
added up, as many CRMs log online orders as deals too, and the same money
would count twice. On the leads side: leads, qualified and won, each
credited to what brought the person before they became a lead, within 90 days.
A company is only what its people said, a work email or a company name. No
visitor is matched to a company by their address, which is guessing about
people who did not say who they are.

These will not match an ad platform's own report, which counts its views and
its own window. The console says how it counts, next to the number.

It reads the events table, so it goes back as far as
`OLANVA_EVENT_RETENTION_DAYS`, now 90 by default so a month can be compared with
the one before.

What ads cost comes from the ad platforms themselves, as a third kind of
source next to webhooks and pulls, so a plugin can add a platform (B257). Only
sales whose own link or click names that platform count for its ads. That
understates a badly tagged account, so the console names each campaign no sale
mentions and gives the tag that fixes it. The other way, crediting a platform
with its whole channel, would hand Meta what LinkedIn earned.

Not here: a report builder, and modelled attribution.

## D39. One currency to report in, and three that are never mixed up

Three currencies meet in a sale, and each has one owner:

- **What was paid**, said by the event. It is stored as it came, for good, and
  it is what every destination gets. Olanva never converts on the way out.
  Ad platforms do that themselves, by their own rates.
- **What a source charges in**, said by the workspace, for events that come with
  an amount and no currency. It is also filled in on the way to a destination,
  as Meta, Google Ads, TikTok, Snapchat and Pinterest refuse a sale without one.
  When nobody has said, nothing is filled in.
- **What is reported in**, chosen by the workspace. It is used only to read:
  totals, charts, returns, companies, audiences, the weekly summary.

So the amounts are kept as paid and changed when read, never when stored.
Reporting in another currency tomorrow gives what it would have given all along.

The rate is the last one published before the day of the sale. The day's own
rate comes out in the afternoon, and would change that morning's total by
evening. Weekends and holidays have none, and use the last one too. A rate over
31 days old is no rate. The bank stopped listing the rouble in March 2022, and
its last rate would still look like an answer.

An amount with no rate is left out of totals and named with them, next to the
number. Leaving it out silently, or adding it as if it were the same money, are
the two ways reports go wrong without anyone seeing.

Rates come from the European Central Bank: free, no key, no account, 29
currencies and the euro, and history to 1999. They are for reference, so a
payment provider's own will differ by a little. A currency it does not list gets
a rate from the workspace, with a day it starts, so correcting one does not
rewrite last year.

A value in an audience's rule is written with its currency. Without it, over 150
would mean something else the day the workspace reports in yen.

A refund is a sale below zero, dated when the money went back. Taking it off the
day of the sale would change a month already reported. It is credited to what
brought the order, so an ad does not keep a sale that came back, and changed at
the order's own rate, so a full refund leaves exactly nothing.

Not here: gains and losses from exchange, and fees.

## D40. A tool can be a file, with or without code

A plugin is a file. An admin gives the one npm pack makes, a tool file, or a
link to either, such as a release on GitHub. Postgres keeps it
(`plugin_files`), so every process loads the same bytes, checks them against
the hash the admin saw, and doesn't need the link again.

There is no registry. Olanva used to look plugins up on npm by name, and that is
gone. Why: it made a public registry part of running Olanva, a private plugin
needed a private one, and pinning what npm resolves took more code than
reading a file. What is lost is adding one by its name. The index does that, by
naming the file (D37).

A packed plugin gets Olanva's own kit and zod beside it, and nothing else. Nothing
is fetched for its other dependencies, so an author bundles them. Why: a file
that fetches more isn't the file the admin saw.

A tool file is JSON that says where a tool takes events, how its key goes and
what each field holds. Most tools a team misses need no more than that, and
the person missing them is a marketer, not a developer. It has a closed set of
values, and no expressions, conditions or loops. What needs those is a
plugin. As there is no code in it, what it shows is all it can do: its host is
written out in the file, a setting can only be the first word of it, and a
redirect is not followed. The console makes one from a form, and reads the
curl example a tool's docs give.

Not yet: sources as files, a tool file in the index, and one request for many
events.

## D41. It is sold as marketing attribution, not as a customer data platform

Olanva is described as open source marketing attribution that also feeds your
ad tools. "Customer data platform" is what it is built like, and stays in the
docs for those who look for one. It isn't in a headline.

Why: the label drew the wrong people and promised the wrong things. Those who
search for it are enterprise data teams, or engineers who want to fill a
warehouse. Analysts expect a CDP to decide and run campaigns, which Olanva
refuses to do (D29). A marketer asks which ad made the sale, and attribution
is the word they already pay under. Telling the ad tools about the sale is
what sets it apart on that shelf.

Not chosen: server-side tracking, which is plumbing again. Web analytics, which
is crowded and would make it another GA4. A category of its own, which takes
money and years to teach.

Small agencies come first. A marketer alone can't install it, and an agency has
the problem with every client.

This is a judgement. No customer has been asked. It holds if marketers shown the
pitch compare it to an attribution tool or to GA4, and is wrong if they don't.
The message itself is in `.agents/product-marketing.md`.

## D42. A plugin asks, an admin allows, and a seal holds it to that

A plugin's manifest asks for what it needs: the hosts it sends to, settings that
hold an address of the person's own, personal details, bringing data in, and a
script on the site. An admin sees these in plain words and turns on each one. They
all start off, for every version, and none carries over from the one before. Why:
the attack on WordPress plugins is an update to one that was trusted, so an update is
where asking matters most. What it costs is a few clicks an update.

Its code runs in QuickJS, a JavaScript engine compiled to WebAssembly, on a thread of
its own. Nothing of the machine is in there. It can ask Olanva for a few things: a
request, held to its hosts at every redirect, a hash, the time and random bytes.
Only text goes between the two. What it says of itself and every answer it gives is
checked against a shape before anything uses it, and its patterns run on its side.

The thread is there because an engine can't always stop itself. It has 64 MB, a second
to think at a stretch and half of each minute. Past that Olanva ends the thread and
starts another. After three times in ten minutes it is left alone until they are over.
Mapping an event is done at once, so the process can stand still for a few seconds
before a frozen plugin is ended.

Why: Olanva holds every customer's details, and a permission that nothing enforces
is only a promise. WordPress plugins are attacked through updates to ones people
already trust (research/plugin-ecosystem.md), so what a plugin can do has to hold
after the day it was added. Our own tools run sealed with the same results, all
but the warehouses.

Not chosen: Node's permission flags, whose own docs say they don't stop malicious
code. A container per plugin, which asks too much of a small server. `node:vm`, which
isn't a security boundary.

What it doesn't do: a script on a page can't be sealed, so it is off by default and
the switch warns. Personal details are found by a field's name, and emails by their
shape, so a phone number typed into a note stays in it.
What a tool does with the data it was allowed is its own business.

A plugin has one thread for all the workspaces that may use it, so it could carry what
it learns in one to another. Each is only told what was allowed, but where two clients
must never meet in one tool, keep it to one workspace (B245) or give each its own Olanva.

A plugin can't be a warehouse. Built-ins ship with Olanva and aren't sealed.

## D43. Updates are found, never added by themselves

A plugin can say where its newest file always is (`olanva.updates`), such as the
latest release on GitHub. Without it, Olanva looks at the link it was added from.
It looks once a day and tells admins, and an admin allows the new version like a new
plugin (D42). It has to be the same plugin with a higher version. Where updates come
from is shown, and marked when a version changes it.

Before a version takes another's place it is opened in the seal. One that
doesn't start is refused, so the one that works is never lost to it. The last
three stay whole, to go back to. A plugin can be turned off without removing it.

Why: WordPress has all of this but the asking (research/plugin-ecosystem.md). It
goes back after an update breaks a site, and trying it first is simpler
and leaves nothing broken in between.

Not chosen: automatic updates, even for a tool file with no code, as one can start
sending to somewhere new. Signed updates, where each has to carry its maker's key. They
would stop a stolen release page, and are worth adding once plugins have makers.

The kit isn't published anywhere. Each Olanva serves the one it runs at
`/plugin-kit.tgz`, so an author builds against exactly what will run it.

The server library comes the same way, at `/server.tgz`. A shop keeps the file with its code and doesn't
install from the address each time, as an upgrade here changes the file and its lockfile would refuse it.

## D44. A client's setup can start the next one

An agency does the same work for each client: the same events, the same tools, the
same audiences. A setup is a workspace's published config and alerts without what is
that client's own. It is taken from a workspace directly, or as a JSON file to keep and
share.

It is closed in what it takes. A tool comes as its name, purposes and event rules,
with no settings at all, rather than with those known to be secret taken out. Why: a
plugin's settings can be anything, and leaving one in by mistake hands one client's
account to another. Anything that names an email or a phone stays behind. The same
rules run on a file coming in, as it may come from anyone.

It lands in the draft (D7), never over what is there. Why: someone has to look at
it, and what a client has was set on purpose.

Not chosen: a workspace that others follow, where a change reaches every client.
That is what an agency asks for next, but one mistake there breaks everyone at once,
and each client's own changes would have to be kept apart from it. A gallery of setups
waits, like the plugin index, until there are some worth listing.

## D45. Work is done in batches, on Postgres alone

The first load test, on a database held to two processors, delivered 320 events a second
against a target of 1,000, and more workers made it slower. The time went on thousands of
small trips to the database, not on the work. So each step now does many at once:

- **Collector.** While a write is under way, requests that arrive share the next one. A
  quiet collector waits for nothing.
- **Routing.** One worker at a time routes a workspace, up to 1,000 events with a few
  statements. What a person learns is worked out in memory, in order, and written once. Two
  people who meet, a link over a limit, or a copy to wait for go one at a time, and take
  every event of the same people with them.
- **Sending.** A worker leases what it sends and holds no transaction while it waits on a
  tool. Each destination goes at its own pace, 16 requests at once at most. A worker that
  dies leaves a lease that runs out in three minutes, and the events go again, as before.

That delivers about 3,200 a second on the same database. The live view is only told of
events while someone watches, as telling Postgres makes every write wait for the last.

Why not Kafka or another queue: one database to run is a promise to those who host this
(D9), and it isn't what was slow. D9's way out stays open for those past it.

The rules of who is who have two ways through them now. One test routes the same messy
events both ways and expects the same people (B294).

## D46. Sign-in is Better Auth's, and who may sign in is ours

Two-step codes and OpenID Connect come from Better Auth, which was here already.
Nothing about passwords, codes or tokens is written here. What Olanva adds is what
a company asks of it: a limit on guessing that every process shares, one place to see
and stop every account, and a log of it all.

Better Auth answers on many more endpoints than the console uses. The api passes on
only those it needs, so none of the rest is a way round what is checked and logged.

An admin makes every account, which vouches for its email. So the company's sign-in
joins the account with that email, and lets nobody new in unless `OLANVA_SSO_SIGN_UP`
says to. Someone who only signs in through the company isn't asked for a second step
here, as the company has its own.

Not yet: SAML, for identity providers that speak only that, and SCIM, which turns accounts
off here when a person leaves the company. Until then an admin does that by hand.

## D47. Visits are written down as they happen

Performance and Journeys used to work visits out from every event each time a page was
opened. With five million events that took four and a half minutes. The router already
sees each person's events in order, so it now writes each visit, with how it came, to
`visits`. A chart reads those.

The rules of a visit live in one place (`packages/insights/src/visits.ts`). They run as
events are routed, again for one person when people are joined or taken apart, and once
over everything when an install from before is upgraded. A test holds the first to the
last (B247).

## D48. Charts count in Postgres, once, and big answers are shared

A chart's sales, leads and refunds are read from the events once into a table that lasts one
request, and every number on the page comes from it. Before, each number read them again. Two
habits matter there. Take the few fields needed out of an event before sorting or grouping, as
its whole body travels along otherwise. And let Postgres know how many rows there are, which it
does for a table and not for a common table expression.

Counting a million visits still takes seconds, and no index changes that. So a slow answer is
kept for five minutes in the api's memory (B302). A second store for charts, such as
ClickHouse, would be faster and one more thing to run, back up and keep in step. The people who
would need it are the ones with the most events, and they can send those to a warehouse now.

## D49. Who may see what is one view, and a group is only a shorter way to say it

A company with thirty workspaces can't add people to each. A group holds workspaces, and a
role on it stands for the same role in each. Besides that a group only holds rules (D52). A workspace is in one group at most and groups don't nest,
as then nobody could say why someone sees something.

`access` in the database works out who is in which workspace now, from their own role, their
group's and the dates either ends. Everything that asks reads it: the api, the collector's
tagger and the seed. `members` and `group_members` are only written to. So a rule changes in
one place, and access that ended is gone everywhere at the same moment.

The nearer role wins, so a group's marketer can be a viewer in one sensitive workspace. The
group's owner is the exception, or the people of one workspace could shut the company out.

The reports role (B307) is a list of what it may read, not of what it may not. A page added
later is closed to it until someone opens it.

## D50. The company's directory is asked at sign-in, and forgotten when that ends

The usual way to keep accounts in step with a company is SCIM, where its identity provider
calls us with every change. It is a second interface to build, secure and set up, and each
provider speaks its own dialect of it. The token someone signs in with already lists their
groups, so that is read, and believed for as long as the sign-in lasts.

What it can't do is act the moment someone is let go. It acts when their sign-in ends, a week
by default and as short as a company sets. An admin can turn someone off at once. SCIM is
worth it when a customer needs minutes.

Only the names of the groups are kept, not a role worked out from them, so `access` (D49) has
no copy to go stale when a rule changes.

## D51. Results asks each workspace, not all of them at once

The page that adds up several brands could have had its own endpoint reading every workspace's
events in one go. It would be a second place that works out sales, and a query no row policy
holds to one workspace. Instead the page asks each workspace for its Performance in one
currency and adds the answers up. Who may see what, the counting and the shared answers (B302)
stay where they are, a slow brand holds up only its own row, and the two pages can't disagree.

It costs one request a brand. At a hundred brands that is still less work than their
Performance pages, and an endpoint can come when someone has a thousand.

## D52. A rule stops the next publish, and never turns off what is live

A rule set at the top could have switched off every tool that breaks it. In a company with
thirty shops, one tick would then stop sales reaching the ad platforms, with nobody at the
shops knowing why. So a rule is checked when a workspace publishes, only on what that publish
changes, and the admin sees what is still live from before.

There are two rules, as each has to be something the software can hold to by itself. Asking
that everyone uses two-step sign-in is a third, and was there already (B298).

## D53. The log is pushed as plain JSON, and each company's tool is not our business

Splunk, Datadog, Sentinel and the rest all take an array of JSON posted with a key in a header, so
that is the one form there is. A connector for each would be ten things to keep up with for the
same few fields.

It is read from the tables the logs already live in, by the last id taken, and not from a queue
of its own. An entry waits ten seconds first, as ids are handed out before a change is kept and one
could otherwise be stepped over. So it comes at least once, in order, and a tool that is down
for a week has it all when it is back.

## D54. A web analytics tool's best questions, asked of sales

Umami shows a site's visitors by page, country, device and link, for any days, and any row narrows
the rest. A marketer comes to expect that. Here the same splits also carry what each brought, which
is the reason to look, so they are columns on the visits already kept for credit (D47) and add up to
the sales whose visit is known. Ad spend is left out of a narrowed page, as a platform's bill can't
be split by country or page and a guess would read as a fact.

Session replay, heatmaps, page speed, errors and dashboards people build themselves stay out. They
answer how a page behaves, not what sold, and the last is a BI tool. `prd/research/umami.md` has
the whole list.

## D55. A client's link is the page itself, with no account behind it

A client who only looks at a number should not need a seat, a password and a second step. So a link
opens Performance to whoever has it. It reads as the reports role does (B307) from a short list of
pages, so a page added later is closed until someone opens it. It is found by its hash, and is also
kept sealed so it can be copied again, as a link nobody can find is made twice and turned off never.

## D56. An assistant gets a key that only reads

A key acts as the person who made it, and an owner's can publish. An assistant's key sits in a
settings file and its reader takes in text strangers wrote, such as a campaign's name in an address.
So its key is a kind of its own that opens the reports and nothing else, whoever made it. The
assistant asks through the api's own routes, so there is no second place that decides who sees what.

## D57. Several sites are one workspace, and a link carries a visitor between domains

A business has a shop, landing pages and often a second domain. An ad opens one and the sale is on
another, so with an id for each the ad earns nothing. A workspace for each site would make that
permanent, as people are never joined across workspaces (D22). So the sites share one.

Subdomains share a cookie, only on a domain that is one of the sites itself. The parent of two
landing pages can be a builder's, shared by thousands, and browsers drop a cookie set there.

Two domains can't share one, so a clicked link carries the id. It is sealed by the collector, so
nobody can read it or make one. A sealed one could still be sent to someone else, to have them
counted as the sender, so the page takes it only when the browser says they came from one of
the business's own sites, and within two minutes. A site that tells the browser to send no referrer
goes without. The id is asked for in the address and not after a `#`, as an app that routes by `#`
would open the wrong page. The script names the business's sites to do this, so a site nobody
should hear of belongs in a workspace of its own.

## D58. Olanva watches landing pages and doesn't make them

Marketers have page builders and like them. What those can't say is whether a page led to a sale
on another site weeks later, so that is what Landing pages is for. It lists only the pages someone
added, as a shop has thousands that visits begin on.

An ad account says what a campaign cost, not what a page did. A cost is shown for a page only when
everyone the campaign brought began there. Shared with other pages, it says so and leaves the sum
out, for the same reason a filter hides ad spend (D54).

## D59. A page test needs no cookie and can be looked at every day

Remembering which page someone got would take a cookie, and one for testing needs a yes first. So
the page is worked out from the request each time, by its address, browser and language, and
nothing is kept. Someone who changes network may see the other page, so each person counts for the
first one they were given.

Marketers look at a test daily. A plain test looked at daily names a winner between two equal pages
far more often than the 1 in 20 it claims. This is a mixture sequential test, which holds however
often it is looked at. Tried on two equal pages looked at after every 20 people, it was wrong in
under 3 of 100 runs. At an order rate of 3 in 100 it takes about 5,000 people to see that a page
sells half as much again.

## D60. What watches the site is a plugin too

A booking calendar or a form is a vendor's own page inside the business's, so a click rule can't see
it finish. Each vendor says so in its own way, and there will always be one more. So a source can be
a script that runs with the Olanva tag, one plugin for each vendor, and the core knows none of them.

The script is handed two things: track an event, and say who the visitor is. The tag decides the
rest, so consent, the visit and the once-only id are the same as for any other event, and an email is
left out for someone who said no. The event is the website's. Which plugin saw it is kept beside it,
to show that the plugin works.

Its settings are on the page for anyone to read, so it can hold no secret. Calendly, Cal.com and
Typeform say that something was sent and not by whom. Asking them would take a key and a call to
their servers for each, so for now the console says what they leave out.

## D61. Removing a source keeps what it brought

A sale is credited to a visit, a person is joined from several sources, and an ad tool has been told.
Taking one source's events back out would change last month's numbers and leave the ad tools
disagreeing with them. So removing a source stops it and hides it, and its row stays, since reports
read its currency and kind to make sense of old events.

Its key is deleted, as a key nobody uses is only a risk. That is why an app is connected again and
not put back. Costs are the one thing that can go too, as nothing else is made from them and
connecting the wrong ad account is an easy slip. What must be gone for good, a person's data, is
Privacy's to erase, and old events go when the workspace stops keeping them.

## D62. Two accounts in one workspace

A workspace is one business. An agency has one for each client, and a group adds them up (B311). Inside
one there can still be two shops, two ad accounts or a pixel for each site. Costs add up by platform
already. What needed care is ids. A shop's own order and customer numbers start at 1, so two shops
would share orders and, worse, people. The later one's ids get its name in front, by itself, as
nobody would know to ask for it. An app whose ids are the same everywhere, such as Shopify, doesn't
need it, and each says which it is (`ownIds`).

A tool takes everything until told otherwise. Which site an event is from is read from its page. An
event from a server or an app goes by the source's name, as it may have no page.

## D63. A chat is tied to its visit by a code someone types

WhatsApp doesn't tell a site who wrote. Its Business API would, at the price of a Meta account, a
number moved to it and a server that answers for it, which a small business with a phone won't do. So
the code travels in the message, where the person can see it, and whoever answers types it into Leads.

A tap isn't a lead, as many never write. A marketer who wants taps counted can say so. The code is
made for the page and kept nowhere, so it needs no consent. Someone who allowed no id gave the business
their number and not their browsing, so the two are not joined.

## D64. What buyers say stands beside the clicks and changes nothing

Some tools fold a survey into the credit, so a sale moves to the podcast its buyer named. Then
nobody can say why a number is what it is. Clicks are what happened and answers are what people
remember, and both are worth reading. So the report shows how many gave each answer and what the
clicks say of those same sales, and credit stays where it was.

The answers are shown in a new order each time, as the first in a list is picked more often. An
answer is only for the business's own reports, so no tool gets it by default.

## D65. Olanva draws nothing on a customer's site

No banner, popup, chat bubble or form. Whatever we drew we would have to make fit every site, in every
language, for every reader, against tools that do only that. The tag is there to listen.

(D71 changed this for the consent banner.) The consent banner stays out for good. What it has to say depends on the country, good ones exist,
and we would be asking for leave to collect our own data. We read what it says.

A plugin may draw when what it is for can't be had without asking the visitor, and only once an owner
connects it. The question of how buyers heard is the one built in. The report needs only the answer, so a
site can ask in a form of its own and connect nothing. The tagger shows on the site to the workspace's
own people alone, so it isn't a case of this.

What a plugin draws can take the business's words, one colour, a corner and light or dark, so it doesn't
look out of place. No styles of their own and no editor. A site that wants more asks in its own form.
A banner was asked about again and stays out: one that holds back only what goes through Olanva would
look like it covers the whole site.

## D66. Profit is a share of the sale, not an accounting system

A return of 3 says nothing of whether an ad made money. What it takes to know is what the goods cost,
and most marketers can say that as one number, such as 45 kept of each 100. So that is what is asked.
A shop that sends each order's cost is believed over it. We don't keep a price list of costs, as
it would be another thing to look after and is wrong the day a supplier changes theirs.

Money given back takes back the same share of it, so a refund never makes a campaign look worse than
the sale made it look good.

## D67. One address, and one command to install

The console and the collector had an address each, a proxy to set up and five keys to make by hand. An
agency's one technical person has an hour, and the easiest tool to install wins that hour. The two parts
share no path, so one address serves both and Caddy comes along to get its certificate. Either can still
have its own address or proxy.

How it is installed is D78 now.

## D68. A chat can be how someone arrived

Until now only a page began a visit, so a sale from an ad that opens WhatsApp had nothing to be credited
to. An app can now say that someone came to the business by it (`context.arrived`), with the campaign,
and that is a visit like any other. Only a connected app may say so.

The collector asks Meta which campaign an ad is in while Meta waits for its answer, for three seconds at
most, with the key that reads ad costs. A slow answer costs the campaign's name and never the lead.

Chats with no code and no ad are left out. They hold suppliers, friends and customers already served,
and a list of leads with those in it teaches ad tools the wrong thing. The text of a message is read
for its code and then dropped, as nobody who writes to a shop expects a marketing tool to keep it.

It reads Meta's own platform. Providers such as Twilio and WATI send messages in shapes of their own, and
each can be a plugin the same way.

## D69. A plugin that draws can be used without its drawing

There are two people here. A marketer wants it to work today, and gets the card. A developer with a design
to keep wants when to ask and where to send the answer, and none of our looks. So a plugin on the page
returns what it can do, and the site's own code gets it by `olanva.plugin(name, use)`. It is a callback, as the
tag's stub can keep one until the script is there. It is never called for a plugin nobody connected.

What we draw is built on those same functions, so the two can't come to differ. A site's own code wins over
ours without a setting. The setting is for the marketer who wants nothing shown until the site's is ready.
Any plugin that draws has to offer this. One that draws nothing may, as WhatsApp does for a QR code.

## D70. A tool is ours or a third party's, and nothing in between

There were three words for how far a plugin could be trusted: verified, community and plugin. Nobody here
reviews other people's code, so "verified" promised what we don't do. What we do know is who made a tool:
it came with Olanva, or an admin added it from a file. That is what it says now, and what it may do is the
admin's to allow either way (D42).

Its maker picks a plugin's name and title, so neither tells two apart. A tool is known here by its package
and its name, such as `olanva-acme:acme`. So an agency can add its own Mailchimp beside ours, and a
built-in of the same name in a later version stops nobody's plugin. People are shown the title.

## D71. There is a consent banner, as a plugin

D65 kept it out, for two reasons. Others do it better, and one that holds back only what goes through
Olanva would look like it covers the whole site. A small business with no banner still has to get one from
somewhere before Olanva is of any use to it, and D69 had made drawing optional. So there is one now, for
a site that has none, and both reasons are answered rather than dropped.

It can cover the site. Any other script marked with what it needs waits for the same answer. The banner's
page says plainly that an unmarked one doesn't wait.

It isn't a consent platform. It speaks no IAB TCF, keeps no register, doesn't scan for cookies and asks the
same of everyone, wherever they are. A site that shows other people's ads in Europe needs a certified one.
It gives no legal advice, and says so.

It can't be set up to mislead. Yes and no look alike, nothing is ticked beforehand, and the way back is
always there. Those aren't settings.

It shows only while Consent hears its answers from the site. That is published like the rest, so connecting
the banner can't take the place of one that works.

## D72. One place for each thing, and one way round

The parts had grown into each other. Adding Reddit changed 25 files, as ten of them each knew the ad
platforms. Seven vendors were listed in two catalogues. The API borrowed from the worker and both from
the collector, so none could be changed alone. The console kept its own copy of what the API answers
with, which nothing checked, and the copy had drifted.

So each kind of thing is said once, and the rest is worked out from it:

- **An ad platform** is an entry in `packages/platforms`: its names, click ids, channel and link tags.
- **A built-in tool** is its folder and a line in the catalogue's dependencies. The core names none. What
  a tool needs from the core, such as the visitor's id on a Shopify cart, is a part of the kit any plugin
  can use.
- **An answer of the API** is a type in `packages/api-types`. The route is held to it when it compiles, and
  the console reads the same one. A config item's type comes from its schema.
- **What two apps need** is a package. `intake` takes events in and `people` knows who is who.

Use goes one way: apps use packages, pages use components, a built-in uses the kit. The linter refuses the
rest, as a rule nobody checks is gone in a month. Folders follow what a thing is about, and a file is split
when two people would change it for two reasons, not at a length.

## D73. An ad's cost stands beside its campaign's, and is never the total

A marketer turns ads on and off, not campaigns, so a campaign opens to its ads. What they cost is kept in a
table of its own, and the campaign's own number stays the one that is added up. Some costs belong to no ad,
as with Google's Performance Max, and platforms leave deleted ads out of one list and not the other. If the
ads were the source, those costs would vanish without a word. Now the difference is shown.

A link should carry the ad's id. A name can be shared by two ads, and Meta keeps sending the one an ad was
first published with. Names still count, as many links already have them, unless two ads share one.

Asking by ad is far more than asking by campaign, so it goes a week at a time and picks up where it stopped.

## D74. An event's facts are kept beside it, and the workspace is asked for once

With five million events, Performance took over five seconds and Journeys nearly eight. Now they take three
and one, and most other reports half what they did. Two things made nearly every
report slow, and neither was the counting.

Reports opened each event's whole body to read when it happened, what was paid and in what. Postgres now
works those out as an event is written, into columns of its own, and one index holds all a chart needs. They
are generated columns, so no code fills them, they can't disagree with the event, and erasing it erases them.
A rule for a time or an amount is one SQL function (`0072_event_facts.sql`), where it was written out in
several reports.

Row-level security asked which workspace this is for every row it passed. It is now asked once for each
query. `ol_isolate` puts that rule on a table, so a new one takes a line and not five.

The first change needs the events table written once more as an install is upgraded, about a minute and a half
for five million events, with everything stopped.

Why not a table of facts filled by the router, as visits are (D47): a visit is made of many events, and these
are each about one. A second table would have to be kept in step when people are joined, erased or replayed.

Storing an event takes Postgres about 30 microseconds more. All its work for one takes about 15% less, as
the workspace is asked for less there too.

Tried and left out: reading the visits once into a table for the page, which took as long as it saved, and
letting Postgres use a second processor, which gave nothing on a small server.

## D75. A newcomer needs Node, pnpm and Docker, and pnpm runs everything

Commands live in `package.json` alone. A Makefile or a justfile would be the same list again, and one more
thing to install or keep in step.

The guide asked for oku first, which few people have. It is a shortcut now. `pnpm dev` and the tests say
what a machine lacks before they start, all of it at once, as an error from Docker or an old Node halfway
through helps nobody. `CONTRIBUTING.md` holds only what a first change needs.

It starts empty but for one workspace the demo shop sends to, so the first click shows up. Filling the demos
took half of the first start, and most changes need none of it, so it is asked for by `pnpm demos`.

A dev container has the three in it, for who has only Docker or keeps their machine clean. It runs the same
commands and holds nothing else, so there is little to keep in step.

## D76. Releases are made by GitHub, from the commits

Release Please reads the commits, keeps the next version waiting as a pull request, and a person decides
when by merging it. GitHub then builds one image for both kinds of processor. Nobody builds a release on
their own machine, so what is in it is what is in the repo.

The Compose file names its version instead of `latest`, so a server changes only when someone upgrades it. The
installer downloads that image, and builds the code beside it when it can't.

Everything shares one version. The packages aren't published yet, and get their own when they are.

## D77. What changed is told twice, to two readers

`CHANGELOG.md` is for whoever runs Olanva. It is made from the commits, so nothing is left out and nobody
has to remember it. A marketer would find little in it, so what they would notice is written by hand, in
`apps/console/src/lib/whats-new.ts`, by whoever makes the change.

It comes with the image, so the console asks nobody what is new and shows only what that install has. It
goes by date, as a version means nothing to a marketer and isn't known when the line is written.

## D78. It installs from a Compose file, with no script

A script was there because Olanva left five keys, a proxy's file and the first admin to whoever installed
it. Now it does those itself, so nothing is left for a script to do. A Compose file is also what people know how
to read, change and hand to Portainer or Coolify. Immich, Authentik, Plausible and Umami do the same.

The keys live in a volume of their own, apart from the data they open, and a command prints them for a
backup. Bundled databases often come with a fixed password, as they have no open port. This one holds
customers, so it gets its own.

The first account is made in the browser, as that is where people expect it. A page open to whoever comes
first could be claimed by a stranger, so it wants a code from the server's logs. The code is worked out from the
install's own secret. Nothing has to be stored or cleaned up.

A release is a draft until its image is built, so the newest one can always be installed.

## D79. The database changes in a step of its own, before the new version

Medusa and most others run migrations as a command before the start, never as each process boots. We had
the step, `setup`, but only inside `docker compose up`, which takes the old version down before it runs
anything. A long change was a long gap in collecting, and a failed one left nothing running. So an upgrade is
`setup` first, then `up`. Everything new goes in as one transaction, so a failure leaves the old version on the
old database. `up` alone still works, for whoever upgrades from a panel, with that gap.

The old version works on the new database until the restart. So a migration only adds, and what
the code stopped using goes a release later. The checks upgrade the last release while orders come in, as a rule
nobody tries is not kept.

There is no way down. Undoing a change loses what was written since, so going back is a restored backup, and an
older version says so instead of starting.

## D80. What is typed in the console doesn't reach inside the server's network

A marketer types where a webhook goes, and sees what it answered. That made Olanva a way to read whatever is beside it:
its own storage, a router, a cloud's keys. Checking the address when it is saved isn't enough, as a name can lead elsewhere
later and a page can send on. So it is checked as each connection is made, in `packages/outgoing`, for whatever a workspace
or an admin typed.

It is blocked until allowed, as most who install it won't read of it. Allowing is a setting on the server and not in the
console, as whoever runs the server knows what is beside it. What the server's own settings name, such as its storage, isn't
held to it.

## D81. A backup copies files through the storage, and the database with its own tool

Copying the storage's volume needs it stopped, which a container can't do. Read as Olanva reads it, nothing stops, and it
works whatever the storage keeps inside. The files never change once written, so a backup shares them with the one before and
keeping seven costs little more than one.

`pg_dump` has to be as new as the database, so it runs from the database's own image and ours stays small. That makes two
steps, which Compose runs in order from one command.
