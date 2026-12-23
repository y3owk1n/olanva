# Olanva

Open source marketing attribution that also feeds your ad tools. It follows
people from the first click to the money, online, by phone or at the front
desk, shows which marketing made the sale, and tells the ad tools, so they can
look for more buyers like them. It is self-hosted (D41).

Underneath it is a customer data platform. One event is collected once, on the
site's own origin, and delivered to every tool that needs it, from the browser,
from the server, or from both with one dedup key. The same pipeline builds
profiles from those events and keeps consent attached to every byte it moves.

It is built for the marketer. After a one-time install by an engineer, a
marketer connects tools, maps events, tests them against each vendor and
publishes, with no deploy and no ticket. Priorities, in order:
**correctness**, then **UX**, then breadth of catalogue.

Packages are `@olanva/*`, the CLI is `olanva`, and cookies use the
`ol_` prefix. The default own-origin path is a neutral `/_e/`, kept free of
the brand so blocklists have nothing to match, and each site can change it.
Language: TypeScript everywhere (D2).

Market and regulation research behind these choices is in `prd/research.md`,
dated. Walkthroughs are in `prd/journeys.md`. Promises are in
`prd/behaviours.md`, cited as B-numbers.

## The problem

A team that sells online runs four to ten tools that each want the same
events: product analytics, GA4, Meta, Google Ads, TikTok, an email tool, a
warehouse. Today each tool gets its own snippet, its own idea of who the user
is, and its own consent check, if any.

That costs them five ways.

- **Nobody knows what made the sale**: each ad platform claims it, the sale
  itself closes in a CRM, on the phone or in a store, and nothing ties the two
  together. Money goes to the ad that claims loudest.

- **Every change is a ticket**: adding TikTok, renaming a conversion or
  fixing a mapping waits on an engineer and a deploy. Marketers either wait
  or reach for a tag manager that nobody reviews.

- **Lost signal**: browser tags are blocked by ad blockers, Safari strips
  click ids and caps script cookies, and vendor domains land on blocklists.
  Conversions go missing and ad platforms optimise on partial data.
- **Double work for server events**: a purchase confirmed by a webhook or a
  backend handler must be sent to every vendor API by hand, with each
  vendor's hashing rules, cookie names and dedup scheme. Teams get it wrong and
  either lose the event or count it twice.
- **No single customer, no single truth**: every tool holds a fragment and
  reports a different number. Consent lives in the CMP and is enforced, or
  not, separately in each snippet. Nobody can say whether a conversion
  reached Meta, or why it did not.

The incumbents solve parts of this. Attribution tools such as Triple Whale and
Northbeam are closed SaaS, sold mostly to online shops. Segment and mParticle are closed SaaS
priced by volume. RudderStack and Snowplow moved to licences that are not open
source. Jitsu is MIT but aims at loading a warehouse, not at ad platforms or
profiles. Server-side GTM and Stape fix delivery but not identity, and they
keep the GTM container model. walkerOS (MIT) is the closest: browser and
server sources, consent queuing and many destinations. It has no identity
graph, no profiles, no durable delivery log with replay and no erasure. See
`prd/research.md`.

## Users

- **Marketer**, the primary user: a growth lead, performance marketer or
  marketing ops person. Owns destinations, vendor connections, event
  mappings, the consent map and audiences, all in the console. Needs to know,
  without reading code, that every conversion reached every ad platform it
  should, and why any did not.
- **Engineer**: installs once. Adds the own-origin route, the script tag,
  the server SDK in the backend and `track` calls with standard event names.
  After that, marketing changes do not reach their queue.
- **Agency or multi-brand team**: runs several sites or clients from one
  install, one workspace each (D22). The first to speak to, as it has the
  problem with every client and someone who can install it (D41).
- **Data engineer**. Wants a clean, complete event stream in the warehouse
  and a raw log to replay from.
- **Privacy or legal owner**. Needs proof that consent was honoured per tool
  and that an erasure request reached every system.

## Promises

- **Collect once, deliver everywhere**: one `track` call reaches every
  destination its config names, through the path each destination needs.
- **Browser and server are one stream**: an event sent from the backend
  carries the same anonymous id, session, consent and click ids as the
  browser that caused it, read from the request. No glue code (B20).
- **One event id across paths**: when a destination gets an event from both
  the browser tag and the server API, both carry the same id and the vendor
  counts it once (B40).
- **First-party by construction**: the SDK script, the collection endpoint
  and the identity cookie are served from the site's own origin under a path
  the site chooses (D4).
- **Consent travels with the event**: every event carries the consent state
  it was collected under. A destination receives it only when its declared
  purposes are granted (B50).
- **Nothing is dropped silently**: every event is in the raw log, every
  delivery has a status, failures retry, and the rest go to a dead letter
  queue the console shows and `olanva replay` resends (B30).
- **Change without a deploy**: a marketer drafts a change, previews it on
  real recent events, checks it with the vendor's own test tool and
  publishes. Every publish is a version with a diff and a one-click rollback
  (D7, D20).
- **Standard events, mapped for you**: `Order Completed` becomes Meta's
  `Purchase`, TikTok's `Purchase` and GA4's `purchase` with value,
  currency and items, with no mapping written by anyone (D18).
- **What you see is what was sent**: the console shows, per event and per
  destination, the exact payload, the vendor's answer, and in plain words why
  anything was skipped. Its counts add up: every event is sent, skipped,
  retrying or dead, nothing else (B129).
- **Bring the tools you already have**: the CRM, the shop, the payment
  provider and the GTM `dataLayer` already hold events and customers. Source
  connectors bring them in, and CRM stages go back to ad platforms as offline
  conversions (D27).
- **Act on the data**: audiences, traits and chosen events go to the
  engagement tool the team already uses, which sends the email, SMS or
  WhatsApp (D29).
- **Events without a ticket**: a marketer defines events from page URLs,
  clicks, form submits and the `dataLayer`, previewed and approved like any
  change (D24).
- **Guided from the first minute**: a setup checklist that ticks itself from
  real traffic, and a link that hands the engineer exactly what to install
  (D26).
- **Profiles you own**: identity resolution and traits run inside the
  deployment, in the user's database, with merge rules they can read (B70).
- **Erasure reaches everything**: one request deletes or suppresses a person
  across the profile store, the raw log and every destination that offers a
  deletion API (B90).

## Delivery paths

A destination declares, per event, how it is delivered.

- `server`: the router sends it from the backend. The default.
- `browser`: the browser SDK runs the vendor's tag or calls the vendor from
  the page. Used when the vendor gives no server API or needs page context.
- `both`: browser and server each send it with the same event id, and the
  vendor dedups. Used for ad platforms where the pixel and the server API
  together give the best match rate (Meta, TikTok).

The browser part of a destination is bundled into the site's script only when
some event uses it, so a server-only setup ships no vendor code (B11).

## Platforms

- Browser SDK: evergreen browsers, ES2020, under 10 KB gzip before any
  destination code.
- Server SDKs: Node, Bun, Deno and edge runtimes (Cloudflare Workers, Vercel
  Edge) from one package. Other languages use Segment's server libraries
  or plain HTTP to the collector (D3, D35).
- Mobile apps: not supported yet (D35).
- Deployment: one container image with `ingest`, `api` and `worker` roles,
  plus Postgres and an S3-compatible bucket. Docker Compose, plus one-click
  templates for common hosts. The edge forwards the own-origin path through
  a recipe (D4). The stack is in D28.

## Integrations

Two directions, one catalogue. Sources bring data in. Destinations send it
out. Some tools are both.

| Category          | Tools, first wave                                                                | In     | Out                       |
| ----------------- | -------------------------------------------------------------------------------- | ------ | ------------------------- |
| Your site and app | browser SDK, server SDK, codeless rules, GTM `dataLayer`, Segment-compatible API | yes    |                           |
| Commerce          | Shopify (web pixel and order webhooks), WooCommerce                              | yes    |                           |
| Payments          | Stripe                                                                           | yes    |                           |
| CRM               | HubSpot, Salesforce, Pipedrive                                                   | yes    | yes                       |
| Engagement tools  | Klaviyo, Customer.io, Braze, Mailchimp, Brevo, Dittofeed                         |        | audiences, traits, events |
| Ad platforms      | Meta, Google Ads, TikTok, LinkedIn, Microsoft Ads, Snapchat, Pinterest           |        | yes                       |
| Analytics         | GA4, PostHog, Mixpanel, Amplitude                                                |        | yes                       |
| Files             | CSV import of customers and offline conversions                                  | yes    |                           |
| Warehouses        | BigQuery, Snowflake, ClickHouse, Postgres                                        | traits | yes                       |
| Anything else     | generic webhook in and out                                                       | yes    | yes                       |

The marketer's main win is the loop: a lead from an ad lands on the site, the
click id is kept on the profile, the deal closes in the CRM weeks later, and
the CRM stage goes back to Meta, Google and TikTok as a conversion with that
click id or the lead id. Ad platforms then optimise for revenue, not form
fills.

## Targets

These are design targets to measure against, not promises. The first and last are met.
The collector's p99 is 50 to 240 ms on a busy laptop, where Postgres' own waits show, and
is still to be measured on a server (`docs/operations.md`, `pnpm bench`).

- One small node (2 vCPU, Postgres beside it) handles 50 million events a
  month with peaks of 1,000 a second.
- Collector p99 under 50 ms to accept a batch.
- An event reaches a server destination within 5 seconds at p95 when the
  destination is healthy.

Past that, the ingest queue swaps to Kafka or Redpanda behind the same
interface (D9).

## Boundaries

These are permanent edges of the product, not deferrals.

- **Not a BI tool.** It draws the few pictures a marketer needs every day: sales
  and visitors over time, where buyers came from, where people drop off, and
  one person's story (D38). It has no report builder, no SQL and no custom
  charts. The analytics tools and the warehouse it feeds do that.
- **Not a CMP.** It reads consent from the user's CMP, TCF and GPP strings,
  and browser signals. It ships no banner, and draws nothing else on a
  customer's site. A plugin an owner connects may ask one thing (D65).
- **Deterministic identity only.** No fingerprinting, no probabilistic
  matching, no IP plus user agent joins. Two records merge only on a shared
  identifier.
- **No consent workarounds.** It never sends an event to a destination whose
  purposes are denied, including "cookieless" pings, unless the user maps a
  destination to the necessary purpose themselves and owns that choice.
- **Catalogue only, never arbitrary script.** A marketer can add any
  destination or source in the catalogue and define codeless events without
  a deploy. Pasting custom JavaScript into the page is not offered. Browser
  code ships only as a catalogue module, core or installed by an admin as a
  plugin, and codeless events only as declarative rules (D16, D24, D30).
- **No made-up credit.** A sale is credited to the first or the last visit that
  brought the person, by evidence. It never models a share for each ad, and
  never counts a view it can't see.
- **Not a sender.** It sends no email, SMS or WhatsApp itself. Journeys,
  templates, deliverability and opt-outs stay in engagement tools, which
  Olanva feeds (D29).
- **Not a warehouse.** It writes to one and, from step 11, reads traits from
  one. Its own history is the raw log plus per-profile daily rollups for
  audiences (D25), not a queryable event store.

## Known hard parts

- **Vendor numbers never match exactly.** Dedup, attribution windows,
  consent, ad blockers on the pixel and vendor-side filtering all move the
  count. The console cannot make them match. It can show its own complete
  ledger and explain each gap in the vendor's terms, which is what a
  marketer needs to trust it.
- **Consent can cost the click id.** A visitor who lands with a `gclid`,
  browses and consents two pages later has no stored click id, because
  storing it needed consent. The product does not work around that. It shows
  click id coverage per destination so the cost of a consent design is a
  number, not a guess (B130).
- **A sent value cannot be taken back.** Vendors keep the first copy of an
  event id (Meta keeps the first within 48 hours), so replaying a corrected
  event with the same id changes nothing, and a new id counts it twice.
  Rollback stops the damage. It cannot undo it. This is why preview, test and
  payload validation come before publish (D20, D21).
- **Selectors break when a site changes.** A redesign silently breaks a
  codeless click rule. Per-rule fire counts and a drop-to-zero alert make the
  break visible the next day (B164).
- **CRMs echo.** Writing a trait to HubSpot triggers HubSpot's own change
  event, which comes back in. Origin tagging and skip-if-unchanged stop the
  loop (B187).
- **Connecting a CRM self-hosted.** HubSpot registers webhooks per app and
  Salesforce streams change events over gRPC. Self-hosted, pull on a schedule
  is the default and webhooks are an optional speed-up (D27).
- **Matching offline conversions.** A deal closed in the CRM converts only if
  the profile kept a click id, a Meta lead id, or a hashable email or phone
  from the original visit. Coverage is shown, not assumed.
- **Shopify stores bend the cookie rules.** A Shopify app proxy gives the
  store a path on its own domain (`/apps/...`), but Shopify strips `Cookie`
  and `Set-Cookie` on that path, so D5's server-set cookie is not available.
  On Shopify the anonymous id is the web pixel's client id plus a
  script-written cookie, which Safari caps at 7 days, checkout events come
  from the web pixel sandbox, and orders come from webhooks. The console
  says which guarantees a Shopify source loses.
- **Not every vendor has a test mode.** Meta and TikTok take a
  `test_event_code`, GA4 has a validation server, Google's Data Manager API
  has `validateOnly`. Others get preview only, and the console says so.

- **Destination upkeep is the real cost.** Vendor APIs change versions,
  fields and auth every year. Segment carries hundreds of integrations. The
  module contract, fixtures and a narrow first catalogue keep this bounded.
- **Some vendors need the browser.** GA4's Measurement Protocol attributes
  events to a session only with the `client_id` and `session_id` from the
  browser's GA cookies, sent within 24 hours of session start, and Google
  says not to make up a `session_id` on the server. It also answers 204 even
  when it drops the payload, so `sent` to GA4 means accepted, not counted.
  Meta and TikTok match best with their own cookies (`_fbp`, `_ttp`). The
  request context bridge carries these when a vendor tag set them (B20), and
  the platform builds only what vendors document, like `fbc` from `fbclid`
  (D17).
- **Browser privacy drifts every release.** Safari caps script cookies at 7
  days without interaction and at 24 hours after link decoration, caps
  cookies from third-party CNAME cloaking at 7 days, and strips click ids in
  Private Browsing. Safari 27 beta reportedly extends both. Own-origin
  collection and server-set cookies are the defence. See `prd/research.md`.
- **Overmerging profiles.** A shared device, a support agent logging in as a
  customer, or a junk value like `null@example.com` can fold thousands of
  people into one profile. Merge rules, value limits and a blocklist guard it
  (B72, B73).
- **At-least-once, not exactly-once.** Retries mean a vendor can see an event
  twice. Every delivery carries the event id as the vendor's idempotency or
  dedup key where the vendor has one.
- **Consent law is moving.** The EU Digital Omnibus may change Article 5(3)
  exemptions and make browser preference signals binding. Purposes are data,
  not code, so a rule change is a config change.
- **Erasing an append-only log.** Raw log files cannot be rewritten cheaply,
  so personal fields in them are encrypted per identifier and erasure
  deletes the keys (D12).

## Build order

Everything below is in scope. The order is dependency order, not priority.
Each step ends with its behaviours passing.

1. Event spec, collector, browser SDK core, own-origin proxy recipes, raw log,
   `olanva tail`. Workspace ids in every table from the start, and
   workspaces and sources created from the CLI.
2. Server SDK and the request context bridge. One event id across browser and
   server.
3. Router, delivery queue, destination module contract, retries, dead letter
   queue, replay. Console as the editor: accounts, workspaces, roles, drafts,
   approvals, publish, rollback, audit log, live event tail, destination
   health, alerts,
   setup checklist and `olanva doctor`. Destinations: webhook, PostHog,
   Mixpanel.
4. Consent: purposes, CMP adapters (TCF v2.3, GPP, Google consent mode,
   OneTrust, Cookiebot), GPC, per destination gating, consent forwarding.
5. Ad platforms on both paths: Meta (Pixel and Conversions API), TikTok (Pixel
   and Events API), GA4 (gtag and Measurement Protocol), Google Ads (gtag and
   Data Manager API). Standard events, guided vendor connections, preview,
   vendor test modes, match signal coverage. Click id capture, PII
   normalising and hashing.
6. Tracking plan: event schemas, validation at the collector, violations,
   typed SDK generation. Codeless events: typed rules, `dataLayer` rules,
   test on URL, then the visual tagger.
7. Identity graph, profiles, merge rules, profile API, click ids kept on the
   profile, daily rollups.
8. Sources: generic webhook, Shopify, Stripe, HubSpot and Salesforce (in and
   out), CSV import. Offline conversions to Meta, Google Ads and TikTok.
9. Privacy operations: erasure, access export, retention, per identifier keys,
   personal fields marked in the tracking plan.
10. Warehouse destinations: BigQuery, Snowflake, ClickHouse, Postgres.
11. Audiences: builder, rollup-based rules, sync to Meta, Google and TikTok.
    Traits read from the warehouse.
12. Activation: engagement tool syncs of audiences, traits and events
    (Klaviyo, Customer.io, Braze, Mailchimp, Brevo, Dittofeed), plugin
    installs.
13. Cut: no Python, Go or mobile SDKs of our own (D35).
14. Cut: no edge collector or hosted mode yet (D36).

## Open questions

Defaults chosen in `prd/decisions.md`. Each is the owner's call to overturn.

- Should credit be shared across every visit by a fixed rule, such as equal
  parts? People who come from attribution tools may expect it. It needs no
  guessing, unlike a model.
- Apache-2.0 for everything, or a source-available core to block resale (D1)?
- TypeScript everywhere, or Go for the collector and router (D2)?
- Postgres as the queue and profile store at first, or Kafka and a column
  store from day one (D9)?
- Build the collection layer on walkerOS (MIT, already has browser and server
  sources and destinations) and spend the effort on routing, identity and
  privacy? Today the spec assumes its own SDKs, for the cookie and event id
  rules in D5 and D8.
