# Glossary

- **Event**: one message in the wire format (D3). Its type is one of
  `identify`, `track`, `page`, `screen`, `group`, `alias`.
- **Event id**: the event's `messageId`, a UUIDv7 set by the SDK that
  created it. The dedup key for every destination (D8).
- **Anonymous id**: the device's id, held in the server-set `ol_id` cookie
  (D5). Every event carries one. Before consent it is page-scoped and marked
  `ephemeral`.
- **User id**: the id the user's own system gives a known person. Set by
  `identify`.
- **Session**: a run of events from one anonymous id with no gap over 30
  minutes. Its id and start time ride on `context.session`.
- **Context**: everything about where an event came from: page, user agent,
  IP, locale, campaign, click ids, vendor cookies, consent, session.
- **Click id**: an ad platform's id on the landing URL (`gclid`, `gbraid`,
  `wbraid`, `fbclid`, `ttclid`, `msclkid`, `li_fat_id`, `ScCid`, `epik`, `oppref`, `rdt_cid`). The SDK sends it to
  the collector, which stores it in `ol_id` so later events carry it.
- **Vendor cookie**: a cookie a vendor's tag sets that its server API wants
  back (`_fbp`, `_fbc`, `_ttp`, `_scid`, `_epik`, `_ga`, `_ga_<id>`, `_gcl_aw`).
- **Source**: a place events come from, with its own write key. A site, a
  backend, a webhook from another tool.
- **Write key**: a public key that names a source. Not a secret in the
  browser. Server sources also send a secret.
- **Own-origin path**: the path on the site's domain that serves the SDK and
  receives events, forwarded to the collector by the site's server (D4).
- **Request context bridge**: what lets the server SDK read the anonymous
  id, session, consent, click ids and vendor cookies from an incoming request,
  out of `ol_id`, `ol_consent` and the vendors' own cookies (B20).
- **Anchor identifier**: the identifier whose key encrypts an event's
  personal fields in the raw log (D12).
- **Collector**: the HTTP service that accepts events, validates them, writes
  them to the raw log and the ingest queue.
- **Router**: the worker that takes events off the ingest queue, applies
  consent, identity and the tracking plan, and creates delivery jobs.
- **Destination**: a configured target, such as Meta for one pixel id. Built
  from a destination module and settings.
- **Destination module**: the code for one vendor: `map`, `server`, and an
  optional `browser` part (D6).
- **Delivery path**: `server`, `browser` or `both`, set per event per
  destination.
- **Delivery**: one event sent, or to be sent, to one destination by one
  path. Server status: `pending`, `sent`, `retrying`, `dead`, `skipped`.
  Browser status: `pending`, `fired`, `failed`, `unconfirmed`, `skipped`.
- **Receipt**: the SDK's report that a destination's browser part ran for an
  event, and how it went. `fired` means the tag ran, not that the vendor
  counted it.
- **Skip reason**: why a delivery was not attempted: `consent`, `filter`,
  `plan`, `suppressed`, `duplicate` (the
  same event id came from another source, B27).
- **Dead letter queue**: deliveries that failed permanently or ran out of
  retries. Replayable.
- **Replay**: resending events from the raw log or the dead letter queue to
  one or more destinations.
- **Purpose**: a named reason for processing that consent grants or denies
  (D11).
- **Consent state**: the purposes granted at the moment an event was
  collected, plus the raw signals they came from.
- **Tracking plan**: the declared events, their property schemas and which
  fields are personal (D15). The console calls it your list, under Tracking.
- **Violation**: an event that breaks the tracking plan. A problem in the
  console.
- **Identifier**: a typed value that names a person or device:
  `anonymous_id`, `user_id`, `email`, `phone`, or a custom type.
- **Identity graph**: identifiers as nodes, links between them as edges
  (D13).
- **Profile**: one person, the connected set of identifiers plus traits.
  Has a stable profile id.
- **Trait**: a named value on a profile, from `identify`, `group` or a
  computation.
- **Tool file**: a destination described in JSON, with no code (D40).
- **Split**: a profile taken apart by a person into two, who are then kept apart.
- **Merge**: two profiles becoming one because an event linked them, or a
  person joined them.
- **Audience**: a rule over traits and events whose members sync to a
  destination (build step 11).
- **Suppression**: a profile that must receive no further processing,
  after an erasure or an objection.
- **Draft**: unpublished config changes in the console. Routes nothing
  (D7).
- **Publish**: turning a draft into a new config version that routes events.
- **Config version**: one published config, with author, time and diff.
  Rollback publishes an old one again.
- **Standard event**: an event in the catalogue's vocabulary, such as
  `Order Completed`, with a default mapping in every destination module
  (D18).
- **Preview**: the draft's payloads for recent real events, shown and not
  sent (D20).
- **Test**: chosen events sent through a vendor's own test facility (D20).
- **Health**: a destination's delivery counts by status and skip reason,
  which add up to the events routed to it (B129).
- **Match signal coverage**: the share of a destination's conversions that
  carried a click id, a hashed email or the vendor cookie (B130).
- **Role**: per workspace, `owner`, `marketer`, `privacy` or `viewer`, plus
  the `approver` permission. Instance admins manage the install (D19).
- **Connection**: a destination's stored credential, by name. Config refers
  to it by that name.
- **Mapping override**: a marketer's change to a module's default mapping,
  in the closed shape of D21.
- **Workspace**: one site, brand or client. Owns its sources, destinations,
  config, profiles and data (D22).
- **Group**: workspaces that belong together, such as a brand, a region or a
  client. A role on it is that role in each of them (D49).
- **Approval**: a second user's sign-off on the exact content of a draft
  (D23).
- **Codeless event**: an event defined by a rule in the console (URL, click,
  form submit, visibility, dataLayer) instead of a `track` call (D24). The
  console never says codeless. It says what catches the event.
- **Visual tagger**: the overlay on the live site that turns clicked elements
  into draft codeless rules.
- **Rollup**: a profile's count and value sum per event name per day, kept
  for audience rules (D25).
- **Source connector**: a catalogue module that brings data in from another
  tool, by webhook, by pull or by file (D27).
- **Cursor**: where a pull source stopped, so the next run starts there.
- **Offline conversion**: a conversion that happens outside the site, such
  as a deal won in a CRM, sent back to an ad platform.
- **Echo**: an event a destination receives that it sent in the first place.
  Blocked (B187).
- **Setup checklist**: first-run items that tick from observed traffic
  (D26).
- **Engagement tool**: an external product that sends campaigns and
  journeys (Klaviyo, Customer.io, Braze). Fed by sync (D29).
- **Plugin**: a file an admin adds, whose modules join the catalogue (D30, D40).
