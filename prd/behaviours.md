# Behaviours

What the product promises. Each line is testable through a public boundary:
an SDK call, the collector's HTTP API, the CLI, the config schema, or the
payload a destination module produces. The tag is the build order step in
`prd/product.md`.

## Collection

- B1 [1] `POST /v1/batch` with a valid write key and events in the wire
  format returns 200 only after every event is in the ingest queue. A batch
  with one invalid event returns 400 naming its index, and no event from the
  batch is queued.
- B2 [1] The collector accepts Segment's single event paths (`/v1/t`,
  `/v1/i`, `/v1/p`, `/v1/s`, `/v1/g`, `/v1/a`) and an analytics.js client
  pointed at it sends events that arrive unchanged in the raw log, apart from
  what B332 hides and the request context the collector adds under `context`
  (`ip`, `userAgent` and vendor cookies), which replay needs (D33).
- B3 [1] A browser source rejects a request whose `Origin` is not in its
  `origins` list with 403.
- B4 [1] Every accepted event appears in the raw log within 60 seconds,
  under the partition for its source and receive hour.
- B5 [4] The first response that carries the identity purpose as granted
  sets `ol_id`, `HttpOnly`, `Secure`, `SameSite=Lax`, on the request's host
  with a 400 day max age. Sites that share a domain have it on that (B330). Every later
  response refreshes its expiry. Before
  that purpose is granted, or after it is denied, no `ol_id` is set and
  events carry a page-scoped anonymous id marked `ephemeral`.
- B330 [4] A visitor is one person across a workspace's sites. A site and its subdomains share
  `ol_id` and `ol_consent` on the site's domain, once both are the workspace's. A link clicked to
  another of its domains takes the visitor's id and ad clicks along, sealed, when they allowed an
  id, and is taken there only within two minutes, from a visitor the browser says came from one of
  those sites, who allows an id there too. An id they already had there joins the two. The address
  is clean again before anything reads it.
- B13 [4] A response to a consent answer that changes consent sets
  `ol_consent` with the granted purposes, the time and the config version.
  The page sends each answer on its own, so a withdrawal reaches the cookie
  even when no event follows. Responses that set or carry identity are
  `private, no-store`.
- B6 [4] A second event more than 30 minutes after the last one from the same
  anonymous id gets a new session id. Within 30 minutes it keeps the old one.
- B7 [1] An event with the same event id and source as one accepted in the
  last 24 hours is accepted and not queued again.
- B8 [1] The browser SDK loads from the own-origin path and sends events to
  the same origin, or to the source's collect host when it has one (B229).
  No request goes to any other host unless a destination's browser part
  makes it.
- B9 [1] Events tracked while the network is down are sent once it returns,
  in order, with their original timestamps. Events tracked just before
  `pagehide` reach the collector.
- B10 [4] Click ids on the landing URL (`gclid`, `gbraid`, `wbraid`,
  `fbclid`, `ttclid`, `msclkid`, `li_fat_id`, `ScCid`, `epik`, `oppref`, `rdt_cid`, and the configured `gclid`
  fallback param) appear under `context.clickIds` on every later event from
  that browser for 90 days, when the click id purpose is granted on the
  landing page. Granted on a later page, they are gone and later events carry
  none.
- B381 [5] A tool that names a click id of its own, as a plugin can, has it kept the same way in each
  workspace that sends to it.
- B11 [3] `/v1/sdk.js` for a source whose published destinations are all
  `server` path contains no destination browser code.
- B12 [1] `olanva tail` prints events as the collector accepts them, filtered by
  source, event name or identifier.
- B15 [1] When the collector rejects a batch for one invalid event, the
  browser SDK drops that event and sends the others in its queue.
- B396 [1] However many events wait, and in whatever language, both SDKs send them in requests small enough for the
  collector.
- B399 [1] What waits in a visitor's browser takes at most half a million letters of the site's own storage, the newest
  first, as an ad blocker can keep the collector away for good.
- B14 [1] `olanva workspace create <name>` prints the new workspace id, and
  `olanva source create` prints the source's write key, plus a secret for
  a server source. The secret is shown once and stored only as a hash.
- B328 [1] The tag alone counts each page a visitor opens, with nothing else to call. In an app
  that never reloads, a new path is a new page, and a sort, a filter or a jump down the page is
  not. A site that calls `page` for one itself isn't counted twice, and `data-pages="off"` on the
  tag leaves it to the site. A page the browser loads ahead counts once it is opened, and
  one the back button brings back counts again.
- B332 [1] An email, a phone number, a name or a password in a page's address is hidden before
  anything keeps it or a tool gets it, in the page and at the collector. The page, the campaign
  and the ad click stay. An email a site sends on purpose is not touched.
- B215 [1] An event from a page whose address carries `utm_` parameters has
  `context.campaign`, with `name` from `utm_campaign` and `source`,
  `medium`, `term` and `content` from the rest, as analytics.js sends it.
  Once the visitor's identity purpose is granted, later pages of the same
  visit without `utm_` parameters carry the landing campaign. A denial
  forgets it.

- B364 [2] An event from a device whose clock is wrong is dated by how long before
  sending it happened. None is dated in the future.

## Browser and server as one stream

- B20 [2] An event sent with `olanva.fromRequest(req)` carries the anonymous
  id, session, consent state, click ids and vendor cookies of the browser that
  made the request, and the page it was on.
- B21 [2] `fromRequest` takes the client IP from the configured trusted proxy
  headers and ignores those headers from an untrusted hop.
- B22 [2] The browser and the server SDK, given the same event name and
  `dedupKey`, produce the same event id.
- B286 [2] An event posted to the collector with a `dedupKey` and no `messageId`
  gets that same id, so a backend in any language needs no SDK to count an
  event once. The install page prints such a request.
- B23 [2] A server event with an `x-ol-event-id` header passed through
  `fromRequest` and no `dedupKey` uses that id.
- B24 [4] A server event with no request and no explicit consent is routed
  under `necessary` only. From step 7 it uses its profile's consent
  instead (B58).
- B25 [2] A server source request without a valid secret returns 401.
- B26 [2] The server SDK runs unchanged in Node, Bun, Deno and Cloudflare
  Workers.
- B27 [3] When a browser source and a server source both send an event with
  the same id, each destination gets one delivery. With `routeFrom` set on the
  event's plan entry, server deliveries wait up to its `wait` (default 10
  minutes) for that source's copy and use it. If it does not come, they use
  the other copy and record `fallback`. Without `routeFrom`, the first copy
  to arrive wins. The unused copy is recorded as `skipped` with reason
  `duplicate`.

## Routing and delivery

- B30 [3] Every accepted event gets one delivery record per configured
  destination and path. A server delivery is `pending`, `sent`, `retrying`,
  `dead` or `skipped`. A browser delivery is `pending`, `fired`, `failed`,
  `unconfirmed` (no receipt within 24 hours) or `skipped`. A skipped delivery
  has a skip reason.
- B31 [3] A delivery that fails with a retryable error retries with
  exponential backoff for up to 24 hours, then goes to `dead`.
- B32 [3] A delivery that fails with a permanent error (vendor 4xx other than
  408 and 429) goes to `dead` without retrying.
- B33 [3] A 429 with `Retry-After` delays that destination's deliveries until
  the given time.
- B367 [3] A tool that takes a request and decides later, as Google Ads does, is asked what
  it threw away. Those show as not delivered, with why.
- B365 [3] When a tool turns the key away and not the event, its events wait up to
  three days for one that works, and it is asked every 15 minutes.
- B34 [3] The console shows, for one event, each destination's status, the
  payload sent and the vendor's response.
- B234 [3] For one event, the console also lists each destination that took
  no copy of it, and why, judged by the published version that routed it:
  turned off, the event is not one it sends, it loads from the raw log as a
  warehouse, or it syncs audiences only. A destination published after the
  event arrived says so. A consent record, which goes nowhere, lists none.
- B35 [3] A destination receives events in batches no larger than its
  module's `batchSize`.
- B36 [3] Replay, from the console or `olanva replay`, resends dead deliveries,
  or raw log events for a time range, to the named destinations with their
  original event ids. It skips deliveries already `sent` unless forced, and
  reports, without sending, events that happened longer ago than the
  module's `maxEventAge`, by the event's own time or its arrival, whichever
  is earlier. One that a restart cuts short goes on from where it was, and sends nothing twice.
- B37 [3] A published config routes every event received from 60 seconds
  after publish. Each event records the config version it was routed under.
- B38 [3] Publishing a draft that fails the config schema is refused with the
  failing fields named, and the published version stays in place.
- B39 [3] A destination module's `map` returns the payload its fixtures
  expect for every fixture event.
- B203 [3] An event rule's `as` renames a track event for that destination
  only, on the server and the browser path alike.

## Dual path delivery

- B40 [5] An event on a `both` path destination is sent by the browser tag
  and by the server API with the same vendor dedup id, which is the event id.
  The console shows both deliveries of the event, the browser one from its
  receipt.
- B41 [5] Meta receives `event_id`, `event_name`, `fbp` and `fbc` unhashed,
  `em` and `ph` normalised and SHA-256 hashed, and `client_ip_address` and
  `client_user_agent` from the event context.
- B42 [5] TikTok receives the event id as `event_id`, `_ttp` and `ttclid`
  when present, and hashed email and phone.
- B43 [5] GA4 defaults to the `browser` path. A GA4 server delivery carries
  `client_id` and `session_id` taken from the `_ga` and `_ga_<id>` cookies of
  the event context. An event with no GA cookies on a GA4 server path is
  skipped with reason `filter`. The module never generates either id (D17).
- B44 [5] A Google Ads conversion carries whichever of `gclid`, `gbraid` and
  `wbraid` the event has, and hashed user data for enhanced conversions.
- B268 [5] A tool that counts every event it gets as a conversion, as Google Ads
  does, gets only its purchase until a destination names others, from the page
  and the server alike. "Every other event" is never one of them.
- B45 [5] Phone numbers are normalised to E.164 using the event's country
  or the source default before hashing. Emails are trimmed and lowercased.
  An event sent again or loaded into a warehouse is read the same way, and so is a file's preview.
- B46 [5] A personal field never leaves the deployment unhashed for a
  destination whose module marks it hashed.
- B47 [5] A Meta delivery for an event with a captured `fbclid` and no
  `_fbc` cookie, or one of an earlier click, carries `fbc` as `fb.1.<ms when first seen>.<fbclid>` with the
  `fbclid` unchanged. A Meta delivery never carries an `fbp` the platform made
  up.
- B368 [5] A tool whose own script keeps the ad click, as Google's and OpenAI's do, loads on
  every page the visitor allows it on. Google Analytics takes nothing but a purchase from the
  page and the server both, as it would count anything else twice.
- B363 [5] An event that lacks the person's email, phone or ad click gets what is known of
  them, for the tools that match on it, so a shopper gives an email once. A sale on the
  site told by a server with no page gets the site's address, as an ad tool takes no
  website sale without one.
- B217 [5] LinkedIn receives an event only when the destination names a
  conversion rule for it, as that rule's conversion with the event id as
  `eventId`, the time in milliseconds, the order value as a decimal string,
  `li_fat_id` when present, and SHA-256 hashed email, phone without its `+`,
  and first and last name. Any other event is skipped with the reason that no
  rule is set for it. A batch LinkedIn refuses for an event's sake is sent
  again without each event it names, which alone go dead.
- B218 [5] Microsoft Ads receives page views as `pageLoad` and other events as
  `custom`, with the event id as `eventId`, `msclkid` without hyphens, and
  SHA-256 hashed email (lowercased, without dots or a `+` tag before the `@`),
  E.164 phone and user id. An event with no email, phone, user id or
  `msclkid` is skipped with that reason. An event Microsoft names in its
  validation errors goes dead alone and, when Microsoft took the request,
  the others count as sent.
- B232 [5] Snapchat receives each standard event as Snap's event name, with
  the event id as `event_id`, the time in milliseconds, `ScCid` as
  `sc_click_id` and the `_scid` cookie as `sc_cookie1` when present, and
  SHA-256 hashed email, phone without its `+`, and user id. An event Snap has
  no name for, and no rule names one, is skipped with that reason. A rule
  picks the name from Snap's list. A test
  goes through Snap's validate endpoint and shows which events it refuses.
- B233 [5] Pinterest receives each standard event as Pinterest's event name,
  with the event id as `event_id`, the time in seconds, the `_epik` cookie
  or else the `epik` click id as `click_id`, value and item prices as text,
  and SHA-256 hashed email, phone without its `+`, and user id, each in a
  list. An event Pinterest has no name for, and no rule names one, is
  skipped with that reason. A rule picks the name from Pinterest's list. An event Pinterest's answer marks as failed goes
  dead alone and the others count as sent. A test is sent with `test=true`.
- B380 [5] Reddit receives each standard event as Reddit's event type, and others as custom
  ones, with the event id, the `rdt_cid` click id and who it was, hashed. An amount goes only
  where Reddit takes one.
- B219 [5] Amplitude receives each event with the event id as `insert_id`,
  the user id and anonymous id as `user_id` and `device_id`, time in
  milliseconds, and an identify as `$identify` setting the traits. An event
  Amplitude names as invalid goes dead alone and the rest of its batch is sent
  again, until no event is named.

## Consent

- B50 [4] A destination receives an event only when every purpose it
  declares is in the event's consent state. Otherwise the delivery is
  `skipped` with reason `consent not granted for` and the missing purposes.
- B51 [4] The browser part of a destination never loads or runs until its
  purposes are granted.
- B52 [4] Browser events tracked before the CMP answers are held on the page
  and sent with the answer attached. If the page closes first they are sent
  with `consent: pending` and routed under `necessary` only.
- B53 [4] The consent state a TCF v2.3 or GPP banner reports through its
  API, Google consent mode state, and OneTrust and Cookiebot state each map
  to purposes through the configured adapter.
- B54 [4] A browser sending `Sec-GPC: 1` gets the purposes in `gpc.deny`
  removed from its consent state.
- B55 [4] A withdrawal of a purpose applies to every event collected after
  it, on both paths, and to no event before it. That goes for a page open in another tab too, and for one the back
  button brings back.
- B204 [4] A browser event's consent signals (the TC string, the GPP string,
  consent mode state, GPC and the CMP read) reach destinations unchanged
  under `context.consent.signals`. A server event built with `fromRequest`
  carries the purposes from `ol_consent` and the GPC signal only (D11).
- B205 [4] In the console a marketer lists the workspace's purposes, picks
  the consent banner and maps its ids to purposes, and ticks a destination's
  purposes from that list. Once published the page reads that banner with
  that map. A purpose still needed by a destination or the visitor id cannot
  be removed, and the console names what needs it.
- B56 [5] Destinations that accept consent fields (Google consent mode
  parameters, Meta and TikTok data processing options) receive the event's
  consent in that form.

## Tracking plan

- B60 [6] An event that breaks its plan schema with `onViolation: "flag"` is
  routed and recorded as a violation. With `"block"` it is recorded, written
  to the raw log and not routed. `olanva replay` routes it once it passes the
  current plan.
- B61 [6] An event name not in the plan follows the plan's `unplanned` rule:
  `allow`, `flag` or `block`.
- B62 [6] `olanva types` emits types from the published tracking plan that make
  `track` reject an unknown event name or a wrong property type at compile
  time.
- B63 [6] The console lists violations by rule with a sample payload and a
  count per day. An event that isn't on the list is added there and then, one or
  all of them, or any event is allowed. One the published plan has settled is gone.

## Identity and profiles

- B70 [7] Events that share any identifier resolve to the same profile.
- B71 [7] `identify` with a user id links the anonymous id to it, and earlier
  events from that anonymous id resolve to the user's profile.
- B72 [7] A link that would give a profile more identifiers of one type than
  its limit is refused and recorded, and the event resolves to the profile of
  its highest priority identifier. The event's other new identifiers join
  that profile, not the one the link was refused from.
- B73 [7] An identifier value on the blocklist never links anything.
- B74 [7] A merge keeps the older profile id. `GET /api/v1/w/<ws>/profiles/<old id>`
  of the absorbed profile returns the surviving profile.
- B75 [7] A trait set later by event timestamp wins, unless the trait has a
  source priority in config.
- B76 [7] `GET /api/v1/w/<ws>/profiles?email=...` (or any identifier type) returns the
  profile, its identifiers and its traits. The endpoint needs an admin key.
- B77 [7] A merge emits a `Profile Merged` event that destinations can
  subscribe to. It reaches only destinations whose events name it.
- B206 [7] A page-scoped anonymous id, or an event without the identity
  purpose, links nothing and makes no profile. Its choice still reaches a
  profile its other identifiers already have.
- B207 [7] A profile keeps a daily count and value sum of each track event.
  An event id sent from both browser and server counts once, and a merge
  adds the two profiles' counts.
- B208 [7] Two routers working at once on events that share identifiers end
  with one profile and nothing parked.
- B278 [12] A person's page says for each email, phone and account when it was
  first tied to them and by which event, while that event is kept.
- B279 [12] An editor can join two people into one, and take one apart by the
  emails, phones, accounts and browsers that are someone else's. A split gives
  each their own events, orders, details, consent and ad clicks, says first how
  much would move, and leaves what is older than the kept events with the
  first. Two people taken or told apart are never joined again but by a person.
- B280 [12] Matching lists people who may be one, with why, strongest first:
  those a limit kept from joining, and those with the same full name where one
  has no email or both emails start alike. It never joins them by itself.
- B281 [12] Matching sets how many emails one person can have, the emails and
  phones that never join people, and which source to believe for a detail. They
  wait in the draft and count from the next event once published.
- B214 [7] The console's People page lists the known people seen most recently
  and finds a person from one search box by email, phone, user id or
  anonymous id, and shows their identifiers,
  traits, consent, click ids and the audiences they are in now. Their
  activity is each event's count, value and last day from the daily counts,
  and their recent events across every profile merged into them. An event's
  page links to the profile it resolved to.
- B225 [3] Long lists come a page at a time, newest first, each page
  continuing exactly where the last ended, with none repeated or skipped
  when many rows share a time: events (filtered by name, type or source on
  the server, or to one person with everyone merged into them), an
  audience's members, the audit log and privacy requests.
  Open alerts always show, however many closed ones came after.
- B226 [3] A marketer picks an event from the events that arrived in the
  last 30 days, with how often, those the draft's tracking plan and
  codeless rules name, and the standard events, instead of typing a name. A new event is named only
  where it is made: the tracking plan, a codeless rule or a file import.
  Adding an event to a destination is one pick. It offers page views,
  identifies and the other calls too, and marks those already listed.
- B231 [3] Tracking shows, for each planned event, how many arrived in the
  last 30 days and when the latest did, or that none did. It lists the events
  arriving that the plan does not, each added in one click.
- B261 [6] A marketer tracks something from one place. They pick what they want
  to know, then how it is caught: clicked on their site, a page that opens, an
  app, a message for a developer, or Google Tag Manager. Each event has a page
  saying where it is, from caught to coming in to the tools that get it, and
  the next step until the first one arrives. Those needing something come
  first. Money and CRM stages are steered away from the browser.
- B224 [3] The console lists each source with when it last sent an event
  and how many in the last day, and tells a source quiet for over a week
  from one that never sent. A website source's page checks each of its
  saved addresses on request: whether the page loads, whether it carries
  the tag with the source's write key, and whether `/_e/` reaches this
  collector. Only those answers come back, never the page.
- B222 [7] An audience in the console lists who is in it now, newest
  joiners first, each by name or email and linking to their profile, and a
  profile names each audience it is in as the marketer named it.
- B216 [7] A profile keeps the campaign of the earliest event that carried
  one as `first_utm_source`, `first_utm_medium`, `first_utm_campaign`,
  `first_utm_term` and `first_utm_content` traits, and of the latest as the
  same `last_utm_` traits. Each set is written whole, so a later visit with
  only a source clears the last campaign. The campaign is the event's
  `context.campaign`, or the `utm_` parameters of its page address. A merge
  keeps the earlier first campaign.

## Privacy operations

- B90 [9] `olanva erase` with any identifier suppresses the profile and
  deletes its traits, identifiers, click ids, rollups and audience
  memberships, deletes the raw log keys
  of all its identifiers, removes it from synced audiences, and calls
  `erase` on every destination module that has one. The suppression keeps
  only hashed identifiers. Audience memberships are deleted from step 11,
  which adds them.
- B91 [9] An event carrying a suppressed identifier is dropped and counted,
  and written to neither the raw log nor the queue. This covers collected
  events, source connector records and CSV rows, so a pull source cannot
  bring an erased person back. An event that resolves to a suppressed
  profile through the graph is dropped at the router.
- B92 [9] `olanva erase` prints a report naming each destination as requested,
  confirmed, failed or not offered. A requested one becomes confirmed or
  failed when the vendor says so, checked hourly. Someone in none of a tool's audiences, or never seen at all, is confirmed at that check.
- B93 [9] After erasure, raw log lines for that profile return personal
  fields as undecryptable on read and in replay.
- B94 [9] `olanva export` with any identifier writes the profile, traits,
  click ids, consent and subscriptions, audience memberships, sends, and
  every raw log event for it to one JSON file. However long it reads, nobody's erasure waits for it.
- B95 [9] Raw log partitions older than the configured retention are
  deleted, and what a warehouse remembers of loading them a day later. Its totals stay.
- B393 [12] Events and the raw log are kept for as many days as the settings say, 90 when they say nothing, and for good
  at 0. A setting that isn't a number of days stops the start in words, before an upgrade changes anything.

## Warehouses

- B100 [10] A warehouse destination creates one table per event name plus
  `tracks`, `identifies`, `pages`, `screens`, `groups`, `aliases` and
  `profiles`, and adds a column when a new property appears.
- B101 [10] A property whose type changes lands in a new column suffixed with
  the type and the load does not fail.
- B102 [10] Loading the same raw log hour twice leaves each event in the
  warehouse once.
- B103 [10] A warehouse gets only what a destination may: no event the plan
  blocks, none without the destination's purposes, and nothing of an erased
  person, even when an hour is loaded again after the erasure.
- B104 [10] The `profiles` table holds one row per profile that granted the
  destination's purposes, with its identifiers and traits, updated within 15
  minutes of a change. An absorbed profile's row names the profile it merged
  into.
- B105 [10] Erasing a person deletes their rows from every warehouse table,
  and leaves those of another person who used the same device. A row written
  while the erasure ran goes too, and a warehouse that failed is asked again.
- B106 [10] A warehouse's health shows the newest hour loaded, the files
  waiting and the last error. Loading an hour range again is one action.

## Audiences

- B110 [11] An audience's members are re-evaluated within 15 minutes of an
  event that changes membership, and at least hourly for rules with a time
  window, so a member whose window expires leaves with no new event.
- B111 [11] Joining and leaving members sync to Meta custom audiences, Google
  Data Manager audiences and TikTok audiences, as add and remove deltas or a
  full replace as each module declares, with identifiers normalised and
  hashed per vendor (D14). Delta modules also reconcile in full daily. A tool that
  refuses to let someone go doesn't stop others joining.
- B112 [11] An audience never syncs a profile whose consent lacks the
  destination's purposes.
- B113 [11] A trait read from a warehouse query on a schedule is set on the
  matching profiles. A row matching no profile, or an erased person, makes
  nothing. The query runs read-only.
- B114 [11] The builder shows the audience's current size and the share of
  members with a hashable email or phone before it is saved.
- B115 [11] Each synced audience shows the vendor's own reported status,
  size or match figures, as the vendor returns them, and the time of the
  last sync. The console does not invent a minimum size.
- B116 [11] A profile that is erased, suppressed or loses the destination's
  purposes is removed from every synced audience at the next sync.
- B117 [11] A rule over an event count in a window uses the profile's daily
  rollups and accepts windows up to the configured lookback (default 90
  days). A longer window is refused with the limit named.
- B118 [11] An audience is a draft until published, and its rules use only
  the closed shape of D25.

## Console and publishing

- B120 [3] A destination added from the catalogue and published receives
  events with no site deploy, and its browser part is in `/v1/sdk.js` within
  60 seconds of publish.
- B121 [3] Every publish creates a config version with its author, time and
  a diff against the one before. Rollback publishes the chosen earlier
  version as a new version.
- B122 [3] A draft changes no routing and no bundle until it is published.
- B123 [3] The admin API refuses an edit from a `viewer`, user and source
  changes from anyone but the workspace's `owner`, approval from anyone
  without the `approver` permission, and erasure from anyone but `privacy`
  or `owner`. Plugin installs need an instance admin.
- B124 [3] A saved vendor secret is never returned by the admin API. The
  console shows only that it is set and its last four characters.
- B125 [3] Every edit, publish, rollback, replay and erasure is in the audit
  log with its actor and time.
  The console says each in words, and someone taken out is named by their email.
- B126 [5] Preview of a draft shows, for the last 100 matching stored events,
  the payload each changed destination gets under the published config and
  under the draft. No request reaches a vendor.
- B127 [5] Test on a destination sends events picked from a list of the latest,
  or the five latest it takes, through its vendor test
  facility (`test_event_code` for Meta and TikTok, `/debug/mp/collect` for
  GA4, `validateOnly` for Google Data Manager) and shows the vendor's answer.
  A webhook destination posts them to its URL, marked as a test with
  `"test": true` in the body and an `X-Olanva-Test` header. A destination
  with no test facility shows that test is not available.
- B128 [5] A standard event with no user mapping reaches each ad destination
  as that vendor's standard event, with value, currency and item ids mapped by
  the module's defaults.
- B129 [3] Destination health shows, for the last 24 hours and 7 days, the
  count of deliveries in each status of B30, per path, with skips grouped by
  reason in plain words. For each destination the counts add up to the
  events routed to it. GA4 shows `accepted by Google`, never `counted`, and
  a browser delivery shows `tag fired`, never `sent`.
- B130 [5] Each ad destination shows the share of its delivered conversions
  that carried a click id, a hashed email, and the vendor cookie, and warns
  when a share falls by half against the 7 days before.
- B131 [3] When a destination's dead deliveries, or those of all of them, or a
  chosen event's volume crosses its threshold, the console raises an alert
  and posts it to the configured email, or Slack or Discord webhook, in plain
  words. An event the site and the server both send counts once. One that can't be checked keeps no other
  from being raised.
- B132 [3] A vendor error shows the vendor's message, the field it names and
  the fix suggested by the module's error catalogue.
- B133 [5] When the SDK reports a CSP violation from a destination's browser
  part, the console names the host the site must allow, for a week after it was last met. A host the
  destination doesn't use is never named, whoever sends it.
- B134 [4] Console counts show events with an `ephemeral` anonymous id apart
  from the rest, as before consent, and do not count them as visitors.
- B135 [5] A server delivery whose mapped payload fails the module's
  `validate` is not sent. It goes to `dead` with the failing fields named.
- B136 [5] Preview lists the `validate` issues of each previewed payload.
  Publishing a draft whose preview has issues asks for confirmation and
  shows their count.
- B137 [5] A test send uses new event ids, never the ids of real events.
- B138 [5] A mapping override accepts only the fields, sources, transforms
  and conditions D21 lists. Anything else is refused with the field named.

## Workspaces

- B140 [1] Every source, write key, config version, profile, identifier key,
  suppression, delivery and raw log partition belongs to one workspace. A
  request with one workspace's write key never reads or writes another's
  data.
- B141 [7] Profiles never merge across workspaces. Two sites in one
  workspace share a profile only through a shared user id, email or phone.
- B142 [3] A user can belong to several workspaces with a different role in
  each, and the console shows only the workspaces they belong to. A link to any other says to ask someone in
  it, in the same words whether there is one or not.
- B143 [1] The UUIDv5 event id of D8 uses the workspace id as its namespace,
  so the same `dedupKey` in two workspaces gives two ids.

## Approvals

- B150 [3] With approvals on, a draft cannot be published until a user other
  than its author with the `approver` permission approves it.
- B151 [3] An approval covers the exact draft content it was given on. Any
  edit to the draft after approval clears it.
- B152 [3] A workspace has one draft at a time, and publish can take a chosen
  subset of its changed items, leaving the rest in the draft. Publishing is
  refused when the version the draft was based on is no longer the published
  one, and the console offers to rebase the draft.
- B223 [3] A chosen unpublished change, or all of them, can be discarded.
  Each goes back to how the draft's base version had it, the other changes
  stay, and a stale copy of the draft is refused as with any edit.
- B227 [3] A change waiting for approval names who can approve it. When no
  one but its authors can, the draft bar says so and points to the setting
  that changes it, instead of leaving Publish disabled without a reason.
- B153 [3] Rollback to an earlier published version needs no approval and is
  recorded in the audit log with who did it and why.
- B154 [3] Approvals can be required for every draft, or only for drafts that
  touch protected items (ad destinations, conversion events, the consent and
  identity items).

## Codeless events

- B160 [6] A codeless rule with a URL match, a click on a selector, a form
  submit or an element becoming visible emits its planned event once per
  match, with the properties its extractors name. A page the back button brings back is no new match.
- B161 [6] A codeless rule never reads the value of an input, textarea or
  select, with one exception: a form rule may name one email or phone field
  as its identify field. Its value is read only on submit, only when the
  identity purpose is granted, and sent as an `identify`. Other extractors
  read only URL parts, element text, attributes and dataLayer keys.
- B162 [6] A codeless rule is part of the draft, previews and gets approved
  like any other change, and reaches the bundle only on publish.
- B163 [6] Test on URL opens the page on the live site with a one-time
  link from the console and shows which draft rules match which elements,
  and what each would send, without sending events.
- B164 [6] Health shows how often each codeless rule fired per day, and
  alerts when a rule that fired in each of the last 7 days fires zero times
  in a day.
- B165 [6] A `dataLayer.push` whose event name matches a dataLayer rule emits
  the mapped event, so sites already on GTM work without new code.
- B166 [6] Mapping a codeless event to an ad platform's purchase event warns
  that browser-observed revenue can be wrong and suggests the server event.
- B167 [6] The visual tagger opens on the live site only with a one-time
  link from the console that expires within 10 minutes, for an editor of
  the workspace on one of its site's addresses. A picked button counts
  only those with its words, and everything on the page that would count
  is outlined. Its rules join the draft
  only when the editor adds them in the console.

## First run

- B170 [3] A new workspace shows a setup checklist whose items tick
  themselves from observed traffic: a page event through the own-origin
  path or the source's collect host, which needs https because browsers report the origin only there [3], `ol_id` set after consent [4], a consent answer read (with no banner,
  the page's own grant counts) [4], a
  server event carrying request context [3], a standard event seen [5], a
  browser and server pair with one event id for the workspace's main
  conversion (`Order Completed` for shops, `Lead Created` for lead sites)
  [3], an `identify` that links a web visitor to an email [7], and a
  destination tested [5] and published [3]. Items arrive with the step in
  brackets. The tested item is listed once the draft or published config has
  a destination with a vendor test mode (B127), so a workspace with none can
  still complete. A webhook's test goes to its live URL and does not tick it.
- B171 [3] An unticked item names what is missing and, for engineer items,
  offers a share link to an install page with the workspace's keys and the
  snippet for the detected platform filled in.
- B172 [3] The install page link works without a console account, shows no
  secrets, and expires after 7 days.
- B173 [3] `olanva doctor` checks the same items from the CLI and exits
  non-zero naming each failing item.
- B174 [3] Once complete, the checklist leaves the home screen. An item that
  later stops being true (no events for an hour, consent signal gone) shows
  as a warning on the home screen.

## Sources and integrations

- B180 [8] A webhook source verifies the vendor's signature and rejects an
  unsigned or badly signed request with 401, recording it.
- B181 [8] A Shopify `orders/create` webhook becomes one `Order Completed`
  with the order id as `dedupKey`, so it dedups with the storefront's own
  event (B22).
- B220 [8] A WooCommerce `order.created` or `order.updated` webhook for an
  order that is paid (processing or completed) becomes one `Order Completed`
  with the order id as `dedupKey`, however many updates follow. A refunded
  order that lists no refunds becomes one `Order Refunded`, else each does
  (B269). An unpaid order is answered and
  ignored, and the unsigned ping WooCommerce sends when a webhook is saved is
  answered 2xx.
- B182 [8] A Stripe `invoice.paid` or `checkout.session.completed` webhook
  becomes the mapped standard event with the Stripe customer id as an
  identifier. A bank payment is an order once it is through. A card saved, an invoice of
  nothing and a shop's test order are none.
- B183 [8] A pull source (HubSpot, Salesforce, Pipedrive) fetches only records changed
  since its stored cursor, and a restart resumes from the cursor without
  gaps or repeats of the same change.
- B400 [8] Connected apps, audiences and warehouses are worked on for several clients at once, so one that takes its
  time holds up nobody else's.
- B184 [8] A CRM record becomes an `identify` with its email, phone and CRM
  id as identifiers, and a configured stage change becomes the mapped event,
  such as `Lead Qualified` or `Deal Won`. A deal is won when the CRM says so, whatever the
  stage is called, and one with nobody on it still counts.
- B373 [8] An order told of by Shopify, Stripe or WooCommerce is of the visit that made it. The
  site's tag puts the visitor's id on a Shopify cart, hidden from the buyer, and on a Stripe
  Payment Link, once the visitor allows an id. With none, how Shopify or WooCommerce says
  they came is the visit. A sale at Shopify's till is one in a store.
- B374 [8] A subscription's next payment counts as money and goes to no ad tool, as no ad
  brought it.
- B221 [8] A Pipedrive pull turns each person changed since its cursor into
  an `identify` with their email, phone and Pipedrive id, and a deal won
  after connecting into one `Deal Won` with its value and currency on the
  deal's person. A deal's person not changed since then is fetched by id,
  so the win carries their email.
- B185 [8] A CRM conversion sent to Google Ads carries the `gclid`, `gbraid`
  or `wbraid` the profile was last seen with inside the vendor's click
  window, or hashed email and phone for enhanced conversions when it has
  none.
- B186 [8] A CRM conversion sent to Meta has `action_source`
  `system_generated` and the Meta lead id when the record has one, and its
  `event_time` within the vendor's limit. Older ones are reported, not sent.
- B211 [8] A CRM conversion sent to TikTok goes as a custom event in its own
  request, with `event_source` `crm`, the CRM event set id, the TikTok lead
  id when the record has one and the CRM's name. Without a CRM event set id
  it is skipped, not sent as a web event. It is sent up to 90 days after it
  happened, where TikTok's web events stop at 7.
- B187 [8] An event that came from a connected app is never delivered back
  to the same app account, and a trait write that would not change the
  destination's value is skipped with reason `unchanged`. One tried again
  leaves out each value a newer event has said since.
- B264 [8] A sale made off the site, by phone, in a store or elsewhere, is
  marked with where it happened (`context.offline`), from a file, by hand or
  by a server. It counts on the day it happened, is credited to the visit
  before it, and goes to each ad tool as what it was. Meta takes store sales
  up to 62 days old, and Snapchat any of them. TikTok takes those of the last
  28 days with an email or a phone, once its offline event set is added, and
  says why it got none before. A row may name its person by an ad click
  alone. The preview says how many are about someone known, how many clicked
  an ad in the 90 days before, and how many are too old for each ad tool.
  One page shows the same of all offline sales, and what each ad tool took.
- B188 [8] A CSV import maps columns to identifiers, traits or event fields,
  previews the first 100 rows with `validate` issues, and imports only after
  the marketer confirms. A file is read as Excel and other tools save it, with commas, semicolons or
  tabs, and accents however they are written. A file that isn't one is told apart. One cut off partway says how far it got, and the same
  file again brings in the rest without counting any twice.
- B270 [8] An amount in a file is read as the file writes it, with a point or a
  comma for cents and any number of decimals. A date such as 03/04/2026 is
  read the way the rest of its column shows. When nothing there settles it,
  the marketer is asked which day it is, and nothing is imported until then.
- B189 [8] Each source shows its last successful run or webhook, records
  received, records rejected with reasons, and alerts after a configured
  silence.
- B369 [8] Analytics tools get each event's campaign, the site before it and its session, by
  the names their own reports read, and an event with no IP address is put nowhere.
- B370 [11] A list in an engagement tool goes on syncing when a call changes nobody's place.
- B371 [8] An order goes to an engagement tool in the form its own revenue is read from, and a
  person's name, address and dates where its emails and segments look for them.
- B372 [3] When a tool stops answering partway through, what it took before isn't sent again.
- B210 [8] Two connector sources sending the same record id make two events.
  An event that names the person only by email, phone or a CRM id reaches a
  vendor that keys on an id with the person's own user or visitor id, so a sale
  joins the visit before it, or the profile id when they have neither.

## Activation

- B190 [12] An audience synced to Klaviyo, Customer.io, Braze, Mailchimp,
  Brevo or Dittofeed adds and removes members as they join and leave, and
  chosen traits update on the vendor's profile.
- B213 [12] An event chosen for Klaviyo, Customer.io, Braze, Mailchimp,
  Brevo or Dittofeed reaches the person in that tool as the tool's own
  event with its properties, keyed by its event id where the tool dedupes
  by one. It never makes anyone the tool can message who was not there
  already, and an event that cannot go is skipped with the reason.
- B201 [12] Adding a plugin shows what it asks to do: the hosts it sends to and the
  purposes it needs, the data it brings in, the personal details it sees and a script
  on the sites, which says that a script on a page can't be sealed off.
- B287 [5] An admin turns on each thing a plugin asks for. All of them start off, and
  one with nothing to do can't be added. Every version is asked for again, whether an
  update or an earlier one, with what it asks for on top marked. A plugin's code
  runs sealed. It reaches only the hosts it asked for and the addresses given in
  the settings it named, over https, and no file, process or key of the machine. One
  that never stops is stopped, the rest goes on, and its panel says so.
- B341 [12] A plugin can bring in what happens on the sites, by a script. It runs once an admin
  allows both bringing data in and the script, and leaves the sites when either is taken back.
- B288 [5] A tool gets a person's email, phone, name, address and IP only when it
  asked for them and an admin allows it. Without, they are taken out of each event
  first, and an email inside other text goes too. Ids and click ids stay.
- B289 [5] Once a day, or when an admin asks, Olanva looks where a plugin says its
  updates are, or at the link it was added from. A newer version of the same plugin
  is shown to admins, and never added by itself.
- B290 [5] A version that doesn't start is refused, and the one before keeps running.
  An admin can go back to any of the last three. A plugin turned off runs nowhere and
  keeps its keys, its settings and what it was allowed.
- B291 [5] Each Olanva gives out the plugin kit it runs, at `/plugin-kit.tgz`.
- B388 [2] Each Olanva gives out its server library at `/server.tgz`, with its types, to install as a package.
  It has the version of the Olanva it came from, and says so on what it sends.
- B401 [2] The server library waits 10 seconds for an answer, or as long as `timeout` says, then sends the
  same events again. One the collector had already taken counts once.
- B235 [12] Installing, upgrading, turning off or removing a plugin, or
  changing what it is allowed, takes effect in the api, ingest and worker within a minute,
  with no restart. Until a process has it, the tools page says it is
  loading, and its events wait (B129).
- B236 [12] A plugin names the plugin kit versions it works with. One the
  running Olanva does not satisfy cannot be installed, and an installed
  one that stops matching stops loading, with the reason on the tools
  page. Manifest fields Olanva does not know are ignored.
- B237 [12] Every process runs a plugin's file as the admin saw it, byte for
  byte, or doesn't run it and says why. Nothing else is fetched for it.
- B238 [12] Every built-in integration is a package with the same manifest
  a plugin has and passes the same contract check, and a plugin built only
  on the published kit runs like a built-in.
- B239 [12] With an index set, the tools page and Add destination list its
  plugins, marked as a third party's like any other (B359). From either, an admin is one click from what a listed plugin
  declares (B201) and adding it, with no link to paste. A file that isn't the one
  its entry was written for is refused. Anyone else is told an admin adds it.
- B240 [12] A version the index blocks cannot be installed, and an installed
  one stops loading within a minute, with the index's reason on the tools
  page. An index that cannot be reached changes nothing.
- B241 [12] Removing a plugin no workspace uses ends its waiting deliveries as
  skipped, `its plugin was removed`, and deletes the connections saved for its
  tools. What was already sent stays with the tool, and the admin is told so
  first.
- B242 [12] While a plugin is stopped, its destinations say so and can be
  removed, every other change still publishes, and an erasure lists each of
  them as failed, never leaves them out.
- B243 [12] Someone in several workspaces, and any admin, starts on all of
  theirs at once. Each shows its events by the hour for the last day and the
  first thing wrong with it: an open alert, a stopped tool, failed deliveries,
  no events for a day. Those with something wrong come first (B142 holds).
- B292 [5] A new workspace can start from another, or from a file saved from one, and
  a workspace can bring one in. The person picks the parts. They land in the draft,
  under what is there already, and alerts are added with nobody to tell. No key,
  setting of a tool, source, member, typed in value, or rule that names an email or
  a phone comes along, whoever made the file. What stayed behind is said, with why.
- B293 [5] A change that still needs something, such as a copied tool with no account,
  says what it needs, waits, and doesn't hold up publishing the rest.
- B294 [2] Events routed many at a time leave every person, choice, count and delivery
  as routing them one at a time would. One workspace's long queue, or one tool that
  answers slowly, holds up no other. A person's erasure waits for anything of theirs
  that is already being sent.
- B295 [12] The collector and the api say they are alive at `/healthz` and ready for work
  at `/readyz`. The worker says so while its routing comes round. Told to stop, each
  finishes what it has before it ends.
- B303 [12] An install can cap the events a second any one source sends each collector.
  A source over it is told when to try again, a burst of ten seconds' worth is fine, and no
  other source is held up. The site's script keeps what it couldn't send and tries again.
- B304 [12] With a token set, `/metrics` tells a team's own monitoring how many events and
  deliveries wait and for how long. It names no workspace, person or tool.
- B296 [12] The console tells a browser to run only its own code, to send nothing
  elsewhere, never to be framed by another site save as B337 says, and to keep nothing the
  api answers.
  Only the sign-in endpoints the console uses exist.
- B297 [12] After eight wrong tries from one address for one account in a quarter of an
  hour, that address waits. One address is held at 40 for all accounts, and one account
  at 100 from everywhere, so nobody can cheaply lock a person out. Every api process
  counts together, and a try is counted before it is made, so many at once don't slip by.
  Someone signed in who is asked for their password again gets eight tries too. A wrong code
  counts against the sign-in it was for, and holds up nobody else.
- B298 [12] Anyone can add a second step to their password: a code from an app on their
  phone, or a backup code that works once. An admin who has it can ask it of everyone,
  and then a person without it adds it before anything else.
- B299 [12] An admin sees every account: where it belongs, how it signs in and when it was
  last here. One turned off is signed out at once and its API keys stop. One reset gets a
  new password, shown once, and its second step and API keys are cleared. An open live view
  ends within seconds. Nobody changes their own, and two admins who turn each other off at once
  leave one of them. An API key works in its one workspace, and
  never on accounts, tools or the install, whoever made it.
- B300 [12] Every sign-in, failed one, account change, plugin change and new workspace is in
  a security log, with who, when and from where. It and each workspace's history
  download as a spreadsheet. What was typed at a failed sign-in is never kept.
- B301 [12] People sign in through their company's own identity provider, over OpenID
  Connect, into the account an admin made for that email. An email the provider says it has
  not checked opens nothing. Someone without an account is told so,
  unless the install lets the company's people in. Passwords can be turned off.
- B302 [12] A page that takes over a second to count is worked out once for everyone in the
  workspace who asks for it, and kept for five minutes or until something in the workspace is
  changed, or someone in it erased. A quicker one is never kept, so most workspaces always
  see this moment.
- B305 [12] The console is light or dark, as the person's computer is set until they pick one in
  the account menu or the command menu. Their pick is kept on that browser, and a page comes
  in it from the first moment. A printed page is always light.
- B383 [12] What's new, in the account menu, lists what changed in Olanva in plain words, the
  latest first, with a link to the page it is on for those who have that page. A dot on the
  account says there is something this browser hasn't shown, until it is opened. The first
  visit has none. It says which version runs and links to its release, and asks no other server.
- B384 [12] While nobody has an account, a new install shows a page that makes the first one, an
  admin. It asks for a code that only the server's logs have, counts wrong tries, and closes
  for good once an account exists.
- B385 [12] An install makes its own passwords and keys on the first start and keeps them. One that is
  set is used, and kept from then on. When a key can't open what is saved, the start stops and says so.
- B386 [12] An upgrade changes the database in a step of its own, all or nothing, while the version
  before still collects. When it can't, it says why and that version goes on. Two at once take
  turns, a busy table is waited for without holding others up, and so is a database that is still
  starting. An older version refuses a newer database.
- B387 [12] A slash at the end of an install's address changes nothing. One with no https:// or http://, or
  with something after the host, stops the start before the database is touched, and says what to write.
  A collector's address that can't be used is said in the logs, and events go on.
- B389 [12] The console works opened over plain http, as on a network at home. Copying does too, and says so
  when a browser refuses it.
- B390 [12] An address typed in the console, such as a webhook's, a warehouse's or a site's, is never reached inside the
  server's own network, by a name that leads there or a redirect either. It says so, and is tried again as any
  other is. The server's settings can allow names, addresses and ranges.
- B394 [12] A request to the console's api can bring 2 MB, or 64 MB for a file from someone signed in. More is refused
  without being kept in memory.
- B395 [12] What can't be kept, such as an id that isn't one or an event nested without end, is refused in words. It is
  never a fault of the server, and never fails what came beside it.
- B397 [12] A write key too long to be one is refused at once and not remembered, so strangers can't fill the
  collector's memory.
- B398 [12] An open live view goes on by itself after the database was away.
- B391 [12] One command backs up all of an install while it runs: the database, every event and its keys. Each backup is
  whole and can be put on a new server, takes room only for what is new, and the oldest go. One that can't be finished is
  never taken for a backup.
- B392 [12] When the server's disk is nearly full, or can hold few more files, an instance admin sees it first on every Home and is told by email, once
  until there is room again. `/metrics` has the room left. Nobody else is told.
- B306 [12] An admin puts workspaces in a group, such as a brand, a region or a client. A
  role on the group is that role in each of its workspaces, and in one added later. A role
  given in a workspace itself wins there, save that a group's owner is an owner in all of it
  and looks after its people. No change leaves a workspace without an owner. Workspaces are
  listed by group, and an owner can rename one.
- B307 [12] The reports role reads Performance, Journeys and Ad costs, and is refused everything
  else, so it never learns who anyone is.
- B308 [12] Access to a workspace or a group can be given a last day. It ends by itself after it,
  API keys included. The only owner can't be given one.
- B310 [12] Where people sign in through their company, a group here can name groups of the
  company's directory and the role each gives. Someone in them is in the group from when they
  next sign in, with the most any of them gives, unless they were added here by hand. It
  lasts as long as that sign-in, which ends after `OLANVA_SESSION_HOURS` however often they come,
  so someone who left the company runs out by themselves, API keys included. A changed rule
  counts at once.
- B311 [12] Someone in several workspaces sees them side by side under Results: sales or leads,
  how each moved, its ad spend and what that gave back, and all of it added up in one
  currency they pick, at each day's rate. The numbers are each workspace's own from
  Performance. Online sales and leads are never added together. A brand with nothing measured
  the time before stops the whole from being compared until it is left out, and a sale with
  no known rate is named and left out. It downloads as a spreadsheet.
- B312 [12] An admin sets rules for every workspace, and stricter ones for a group: that someone
  other than the author approves before publishing, for the riskier changes or for all, and
  that every tool waits for the visitor's yes. The stricter one counts, and a workspace can be
  stricter still but never less. Nothing against a rule can be published or brought back by
  going back a version, nor can a site without a banner say yes for its visitors. What was live
  before stays, and the admin is told which workspaces it is, and where nobody can approve.
- B313 [12] A tab left open while a new version goes live carries on: a page it can no longer
  find is loaded afresh, where the person was going. No file or request of the console
  has "ad" as a word in its address, so an ad blocker stops none of its pages. A request something
  in the browser did stop says so, and what to do.
- B314 [12] An admin can have the security log, and every workspace's own, sent to an address of
  theirs as they are written, within half a minute. A test entry has to get there before the
  address is kept. While it can't be reached nothing is lost, the page says so, and it is
  tried again by itself. Its key is never shown again. An entry can come twice, with the
  same id.
- B315 [12] Bots count for nothing, by what they call themselves. Nor do the workspace's own
  people: a link from the source's page leaves out the browser it is opened in, and an address
  or a range leaves out an office. The page says how many events were left out.
- B316 [12] A visit knows the page it began on, the last one, how many were opened, and which ad
  and words its link names.
- B317 [12] A visit knows its country and whether it was a phone, a tablet or a computer. The
  country is what the site's own platform says, or by a list that ships with Olanva, so an
  address is asked about nowhere else, and nothing nearer than a country is kept.
- B318 [12] Performance can be narrowed to one channel, campaign, ad, search words, landing page,
  country, device or site before, or several of these at once, by picking a row. Every number
  is then of those visits and what they brought, the time before too. Ad spend is left out, as
  it can't be split that way. The address keeps it, so a link shows the same.
- B319 [12] Performance, Journeys, Companies and Results take today, yesterday, this month, last
  month or any days up to a year, whole where the viewer is, compared with as many before.
- B320 [12] Performance shows visitors, how many left at once, orders and sales by landing page,
  country, device, ad, search words and the site before, and which pages people leave from.
  Each split adds up to the sales whose visit is known.
- B329 [12] A workspace can have several sites, such as a shop and its landing pages. Performance
  splits and narrows by site, a page says which site it is on, and a visitor who goes from one to
  another isn't counted as sent by someone else. An event caught with no code can count on one
  site alone.
- B331 [12] Landing pages lists the pages a marketer sends people to, on any of the workspace's
  sites, with who began there, how many left at once, what they went on to buy or ask for, and the
  campaigns that brought them. An ad's cost is shown for a page only when it opens no other, and
  is never split. A new page says what it still needs: its site on the list, the tag, or a way to
  Olanva. Pages the workspace's links open and nobody added are offered.
- B333 [12] A marketer sets what they want of each month: sales, orders, leads or won revenue at
  least, and an ad cost for each order or lead at most. Performance, a client's link and the
  weekly summary say how far along it is and where it ends at this pace. A client's link shows no
  goal about costs unless it shows ad spend. A goal keeps its worth when the currency changes.
- B334 [12] An alert can watch the numbers: orders, leads or visitors well under what those days of
  the week usually bring, beyond chance, a campaign that cost a given amount in a week and brought
  nothing, and a goal the month is heading short of. Each is looked at once a day, in the morning
  where the business is, and told once while it lasts. Something new is told again.
- B335 [12] Two landing pages can be tested behind one short link. Half of the people who open it
  get each, the same person gets the same one, and nothing is kept to do that. Each person counts
  for the page they were given first, by whether they bought or became a lead after. It names a
  better page only when chance would do it less than 1 time in 20, however often it is looked
  at. Keeping one ends the test, and the link goes on working.
- B336 [12] Performance can be put beside the same days last year in place of the time just before,
  once a workspace has kept events that long.
- B337 [12] A client's link can name one site that may show it inside a page. That site gets it
  live, and no other can. The rest of Olanva is never shown inside another site.
- B338 [12] What Performance is narrowed to can be saved under a name, for everyone in the
  workspace to pick again.
- B339 [12] Leads lists each lead with what its form said, what brought it and how it turned out:
  new, good, won or not a fit. A marketer marks one with a tap, and one that is won with what it
  was worth. Five minutes later good and won go to Performance and the ad tools as a CRM's would,
  credited to what brought the lead. One taken back stops counting here, marked again it is told
  once, and the page says when ad tools were told already. A CRM's own stages show in the same
  place. A lead who allowed no id is counted, and no tool that needs a yes is told.
- B340 [12] A booking or a form made with Calendly, Cal.com, Typeform, Tally or HubSpot on the
  workspace's sites counts once as the event picked for it, with the visit that brought it, and
  nothing is added to the site. Who sent it is kept only for a visitor who allows an id, from the
  tools that say. A message that isn't the tool's counts nothing. Its page shows how many came in
  30 days.
- B375 [12] One thing told of twice, as a booking is by the page and by the calendar app, is one
  event about one person. Each copy takes the email, phone or visitor the other has, in whichever order they
  come, unless the visitor allowed no id.
- B376 [12] A lead who never came to the site counts with the ad or link that brought them: from
  a form in a Google, Facebook or Instagram ad, a call CallRail tracked, or a Calendly, Cal.com or Typeform link
  shared elsewhere. Test leads, repeat callers and moved bookings aren't new ones. Calendly is told where
  to send by itself, and what it refuses is shown.
- B377 [12] A form of Contact Form 7, Gravity Forms, WPForms or Elementor counts once the site says it
  was sent, so one with a mistake in it doesn't.
- B378 [12] Any app that can post to an address can bring in leads or orders. Who it was, how much, the
  order number, the campaign and the ad click are found by what the fields are called, or where a
  marketer says they are. The same thing sent twice is one event, nothing else in it is kept, and
  one that names nobody is refused.
- B379 [12] A deal won in GoHighLevel after connecting is one sale, with the ad click GoHighLevel kept.
- B342 [12] An owner can remove any source. From then on nothing comes in from it, whatever still
  sends, its saved key is deleted and an alert on it going quiet goes too. Everything it brought
  stays in every report. A website, a server or a tool on the site can be put back as it was, and
  an app is connected again. An ad account's costs can go with it, for when it was the wrong one.
  One an event is set to be taken from is refused until the event is changed.
  Before it is removed the owner is told what would change for that one: whether it still sends,
  which sales or leads come from nowhere else, and which tools, alerts and tools on the site stop.
- B346 [12] With WhatsApp connected, a tap on a WhatsApp link on the site puts a short code at the end
  of the first message. When that person writes, a marketer adds them as a lead by the code, with a
  name, phone or email, and the lead has the visit and ad that brought it. The same code twice is one
  lead. Someone who allowed no id is a lead tied to no visit.
- B347 [12] Buyers or leads can be asked, once, how they heard, right after the order or on the thank
  you page. Performance sets what they said beside what their clicks say, and changes neither.
  An answer goes to no tool unless it is named there. Someone who closes it isn't asked again.
  Its words, its colour, its corner and light or dark are the business's to pick.
- B348 [12] A business says what it keeps of each sale once the goods are paid for, or an order says what
  its goods cost. Performance then shows profit after ads, and whether each ad campaign made or lost
  money. With neither said, or only some orders saying, it shows no profit. A client's link never does.
- B349 [12] Each ad campaign shows how many of its orders were their buyer's first, as far back as
  Olanva knows, and what the ads cost for each.
- B350 [12] Beside the sales a channel is credited with, Performance says how many more it helped: sales
  with a visit from it in the time that counts, which another channel got the credit for. It is a
  count and no share of a sale is moved. A direct visit helps nobody.
- B351 [12] Performance says what buyers spend on their first order and after it, by what brought that
  first order. It covers buyers of the past year whose time has passed, and says nothing until there
  are enough of them.
- B353 [12] ChatGPT Ads gets sales and leads through its Conversions API and its pixel under one event
  id, with its click id and what identifies the person hashed. One event it refuses holds back no
  other. Its ads' costs are read as the other platforms' are, and a click on one is a paid visit,
  where a link in an answer isn't.
- B352 [12] One Compose file installs Olanva on a server with Docker, behind HTTPS on one address, and
  a newer one in its place upgrades it. With no settings it runs for that machine only.
- B354 [12] With WhatsApp Business connected, a message carrying a site's code becomes that visit's lead
  by itself, once, whether it is also added by hand or sent twice. Its address answers Meta's check only
  with the right word, and takes only what Meta signed. What people write is never kept, and a chat
  with no code and no ad is left out.
- B355 [12] Someone who writes from an ad that opens WhatsApp is a lead of that ad, though they never saw
  the site, with its campaign when Meta's costs are connected. A marketer may say that their notice
  covers telling ad tools, and it speaks for no one who answered on the site. How the lead turned
  out goes back to Meta under the ad's click, weeks later too.
- B356 [12] What a plugin does on the site can be used in two ways: as it comes, or by the site's own code
  in the site's own design. The code may run before Olanva's script is there. While a site asks how
  buyers heard in its own way, our card isn't shown, and the answers count the same. The source's page
  has the code to hand to a developer.
- B357 [12] Every tool that comes with Olanva links to its code, from the tool, its source or its
  destination. The page there says what it sends and where, whose yes it needs and how to set it up, as
  its code has it now. A plugin can name where its own is, shown as its maker's word.
- B358 [4] A site says when someone signs out. What they did before is theirs, and what is done after
  is by someone new, with a new id, no user id and no ad, on this page and the next. Their answer on
  consent stands.
- B359 [12] A tool from a plugin says a third party made it, wherever tools are picked, and one of ours
  says so when opened. One may have the name and title of a built-in or of another plugin's. Each keeps
  its own settings, keys and events, and its script on a site. Two with one title show their packages too.
- B360 [12] A site with no banner can use Olanva's. It asks about each choice under Consent, with none ticked
  beforehand, and refusing takes one click on a button like the one that allows. Nothing is sent before
  the answer. It asks each browser once, again after the months chosen or when a choice is added, and
  anyone can change their mind from any page. A choice their browser refuses by itself stays off.
- B361 [12] Other scripts on the site marked with what they need run once a visitor allows it, and not
  before. Taking that back reloads the page without them.
- B362 [12] The banner stays away while Consent listens to another one, and its page says so and changes it.
  A site can ask in its own design with the same words, choices and memory.
- B343 [12] A tool can take events only from the sites and sources ticked for it, on the page and
  from the server, so each site can have its own pixel. An event it leaves out says why.
- B344 [12] A workspace can have two of the same app or ad account, each under its own name. Two
  shops that both have an order 101 and a customer 5 are never mixed up: the later one's carry
  its name. One removed and connected again goes on as it was.
- B345 [12] A source can be paused and resumed, which is offered before removing one. While paused
  nothing comes in from it, a website's pixels don't load, and whatever sends still gets an answer,
  so no app gives up on it. It keeps its key and settings, and no alert says it went quiet. A CRM
  or an ad account reads what changed meanwhile once it is resumed. Removing a tool offers to turn
  it off instead.
- B321 [12] Performance says how many people did something on the site in the last five minutes,
  what they look at, how they came and from which countries.
- B322 [12] Someone who may edit notes what happened on a day, and it stands on Performance's
  chart for everyone who sees it.
- B323 [12] Someone who may edit makes a link that shows Performance, its splits and its notes to
  whoever has it, live and without an account. It never says who anyone is, opens nothing
  else, and leaves out ad spend unless asked to show it. It can be given a last day and
  turned off, and says when it was last opened. No search engine lists it.
- B324 [12] Performance splits a shop's orders and sales by whether it was the buyer's first, as far
  back as Olanva knows, with what an order is worth in each. It says what share of first-time
  buyers bought again within 30, 60 or 90 days, counting only those whose days have passed.
- B325 [12] A campaign link can be made short, on the site's own address. Opening it goes on to the
  page with whatever was added to the address, in whatever letters that is, and counts a click, but not a bot's. It can be
  sent to another page later without changing, so a printed code keeps working. Campaign links
  lists them with their clicks.
- B326 [12] An AI assistant can be given a key to ask about the numbers: Performance, its splits,
  returning buyers, Journeys and notes. The key reads the reports of one workspace and can do
  nothing else, whatever the person who made it may do. It never says who anyone is.
- B327 [12] Performance shows visits, orders or leads by the day of the week and the hour where the
  viewer is, and names the busiest of each.
- B309 [12] An admin downloads every person and each workspace they can open, with their role,
  where it comes from, when it ends, when they were last here and whether they have a
  second step.
- B244 [12] The tools page shows everyone every destination and source, built
  in, installed or listed by the index, and which of their workspaces use it.
  Each opens straight into setting it up. An admin installs there, sees when it
  is ready, and sees every workspace to clear before a plugin can be removed.
- B245 [12] An admin chooses which workspaces may use a plugin, every one by
  default. Elsewhere its tools cannot be set up, published or rolled back to,
  and the console says an admin turns it on. A workspace that still uses it
  cannot be left out.
- B284 [5] An admin adds a plugin from a file, or a link to one: one a
  developer packed, or a tool file. A link is read once, and never needed again. It shows what it does, and the version it would
  replace, before it is added. A packed plugin runs with Olanva's own kit and
  zod, and one that needs anything else not inside it is refused. A tool file
  has no code. It sends only what it names, only to the host it shows, one
  event a request, and says why an event it can't fill was not sent. Every
  process checks the file against the one the admin saw.
- B285 [5] An admin makes a tool file on a page, with no code: its address, how
  its key goes, what each field holds and which events it takes, beside what it
  would get for an order. An example from the tool's docs, as curl, fills it in,
  without the key in it. It can be changed there, and saved to share.
- B229 [3] A site that cannot forward a path collects through a subdomain
  of its own domain (D4). The owner names it on the source and is shown the
  DNS record to add. The collector takes events there only from the
  source's sites, keeps one visitor across pages, and the site's own server
  still reads the visitor's cookies. A host outside the site's domain is
  refused.
- B230 [5] A webhook destination set to one event per request posts each
  event as the whole body, one request each, and each delivery succeeds or
  fails on its own answer.

## Numbers for marketers

- B246 [12] Performance shows sales, orders, visitors and the share of visitors
  who bought, by day in the viewer's time zone, for 7, 30 or 90 days. Each is
  compared with the same time before, when events go back that far, by the days there even when the clocks
  changed. An order counts once however many copies arrived.
- B247 [12] Each sale belongs to the channel and campaign of the last visit
  before it that was not direct, within 30 days, or of the first visit when
  the marketer chooses. A sale with no visit behind it is shown as not known.
  A visit ends after 30 quiet minutes, or when the same person comes again by
  another campaign or ad click.
- B248 [12] Journeys shows, for people who visited, how many reached each step
  and where the rest left, by the channel that brought them. The steps are the
  shop's usual ones until a marketer picks their own from the events seen.
- B249 [12] A person's page tells their story by visit: how they came, what they
  did, and what they bought, newest first. An event's page, and a page view in
  the list, say what brought the visit in the same words.
- B273 [12] People can be listed by who was here last, who spent the most, less
  what went back, or who is new this week, each with what they last did, what
  first brought them and what they spent. A part of a name or an email finds
  them too. A sale from a file counts on the day it happened, here and in
  their story, which says when it was in a store or by phone. A person's page
  opens with what they are worth.
- B274 [12] Home lists what needs a look before the numbers: open alerts, an app
  or ad account that can't be read, a tool or audience that failed, a file of
  ad costs that stopped days ago, sales left out for want of a rate or a
  currency, and ads that can't be followed. Each says what to do and leads
  there, is said once, and goes when it is put right.
- B283 [12] Home warns 10 days before a connection's key ends by itself, as
  LinkedIn's do after 60 days, with where to renew it. It goes once renewed.
- B275 [12] Cmd K, or Ctrl K, opens one box from anywhere in a workspace. It
  finds pages by the words marketers use for them, things to do, the
  workspace's own tools, audiences, events and sources, other workspaces,
  people by a part of their name or email, and an order by its number. It
  forgives a slip, works by keys alone, offers only what the role may do, and
  doesn't open over something half filled in. It remembers what was opened on
  that browser, and never a person.
- B276 [12] A website's addresses can be changed after it is added, and at least
  one stays. An address that has its tag and isn't on the list is shown on the
  source's page with one click to add it, at most 20 of them, and on Home when
  it is on a domain the website already uses.
- B277 [12] Until anything has come into a workspace, Performance and Journeys
  draw an example of themselves, marked as one, for how the business sells.
  Above it is the next step, adding the website or getting its tag. It is
  gone with the first event.
- B251 [12] A workspace says how it sells: online, through leads, or both. With both, Performance and Journeys switch between the two sides and
  never add them up. Events of a side it does not show are pointed out, with
  one click to show it. The leads side shows leads, qualified leads,
  closed sales and their revenue in place of orders and sales. Each belongs to
  the channel that brought the person before they became a lead, within 90
  days, so a deal won in the CRM weeks later counts for the ad that started
  it. Journeys shows the time between stages.
- B252 [12] Companies lists the companies of known people by their work email
  or the company they gave: who came, when, what they opened, and how far they
  got, from a lead to a customer who closed a sale or ordered online. A visitor who gave no name is never matched to a company. The 200 here
  most lately are listed, each opens to its 50 most recent people, and a search
  or a stage looks through them all. The number by each stage counts them all.
- B282 [12] A workspace says who buys: people, companies, or both, whichever way
  it sells. Companies is in the menu only with companies among them, and what
  is suggested to track fits who buys. The leads side reads the same for both.
- B255 [12] An audience's rule reads as a sentence and counts its people as it
  changes. What is known about people is picked from what they have, with its
  values where there are at most 12.
- B256 [12] The events list names a known person and says what each event was
  about: the page, the products or the money.
- B265 [12] Every total is in the one currency the workspace reports in, chosen
  by its people. Each sale, deal and ad cost is changed to it at the last rate
  published before its day, so a total never moves once it is in. One with no
  rate, or whose last rate is over a month old, is named with its amount and
  added to nothing. A workspace can set its own rate, which wins, and a new one
  leaves past days alone unless asked. An order's amount and currency come from
  the same copy, the server's before the page's. An event's own currency always
  counts, else what its source is said to charge in. An audience's amount keeps
  its currency when the workspace reports in another. Until a currency is
  chosen, the one paid in most is used, and the console asks.
- B267 [5] A destination gets what was paid, never changed to another currency.
  An amount with no currency gets the one its source is said to charge in, on
  both paths. With none said, nothing is assumed, and an ad tool that needs one
  refuses it by name.
- B269 [12] Money given back comes off sales on the day it is given back, from
  what brought the order. It is worth what it was on the order's own day, so an
  order refunded in full comes to nothing, and all of an order's refunds never
  come to more than it. One that names no amount is the whole order. Orders
  still count. What a person spent, and an audience's amount, are what they
  kept. A refund that names only its order or payment is about whoever that
  order was, also when Stripe says which invoice the payment was for apart. An order
  cancelled before any money was taken, as one paid on delivery, comes off whole. Shopify's `refunds/create`, Stripe's `refund.created` and each
  refund on a WooCommerce order become one `Order Refunded`, and so does a row
  of a file with an order number.
- B266 [12] The European Central Bank's rates are read a few times a day, from a
  mirror, or not at all. A rate once stored never changes.
- B257 [12] A connected ad account's cost is read hourly, a campaign a day, and
  the last 30 days again each time, and the days missed while it was paused or
  couldn't be read, up to 90 days back. Performance sets it against the sales
  whose link or click came from that platform's ads: what came back for each
  unit spent, or what an order or a lead cost, in all and for each campaign.
  A campaign no sale names is shown as such, with the tag that links it.
- B366 [12] What a campaign cost stays in the numbers after it is archived or deleted.
  What Meta's account spent on campaigns put away before is one line.
- B271 [12] LinkedIn's, TikTok's, Snapchat's and Pinterest's costs are read the same way as Meta's
  and Google's. When campaigns on two platforms share a name, a sale goes to the
  one its link says it came by, and to neither when the link can't say.
- B382 [12] A campaign on Performance opens to what each of its ads cost and brought, or each ad set or ad
  group, for Meta and Google. A sale goes to the ad whose id its link carries, else the ad with that name.
  Sales whose link names no ad are said apart, with the tag that fixes it. When they are more than one in
  ten, each ad's own number is the least it brought, and none is called a loss. A cost no ad accounts for
  is said too, as with Google's Performance Max. When the ads can't be read, the campaigns still are, and
  the source says so. A client's link shows campaigns only.
- B272 [12] One page shows what each ad platform cost in 30 days and how that
  comes in, by a connected account, a file or by hand. An ad tool's export is
  read as it is, with lines above the column names, a total below, tabs, and a
  currency only in a column's name. It says what it found and left out before
  anything is added. A cost with no days is shared evenly over the ones the
  marketer gives. The same campaign and day again replaces what was there. A
  connected account's own days count over a file's. A cost from anywhere else,
  such as an influencer, is tied to sales by its campaign's name. Performance
  says when a platform's file stops before the days shown.
- B258 [12] A destination says what its tool gets from the events arriving now,
  in the tool's own names, and which it has no name for and so never gets.
  Consent says which tools each yes lets through.
- B262 [5] An event can be off for one destination while every other still goes
  there. One set to go by the server alone is never sent by the page too.
- B263 [3] One page sets every event against every destination: how many came in
  and, for each, how many got there, failed, are on the way or were held back
  and why. It says first what needs a look, a destination that refuses events
  or gets none of them, and events that go nowhere. Any square switches that
  event on or off for that destination, and failed ones can be sent again.
- B259 [12] Campaign links makes a link for a place it will be shared and a
  campaign, says the channel Performance will count it under, and warns when
  the page is on a site no source covers. A campaign already seen keeps its
  spelling. The link comes as a QR code too.
- B260 [12] What Performance shows can be copied as headlines, printed without
  the console around it, or downloaded as a spreadsheet for each of its tables.
  No cell of one can run as a formula.
- B254 [12] A weekly summary goes to the emails and the Slack or Discord channel
  a marketer names, on the day and hour they pick where they are. It covers the
  last 7 whole days for each way the workspace sells: the numbers and how they
  moved, why, what brought the most, and where most people stop. It is shown
  before it is set up, can be sent at once, and says how the last one went. A
  week with nothing in it sends nothing.
- B253 [12] Audiences offers ready-made ones for how the workspace sells, such
  as people who left a cart, whose events arrive and that nobody made yet.
  Each opens filled in and counted.
- B402 [12] A page says a number or a state only once it has been read. While it waits it shows that it waits, and a
  part that couldn't load is said, with a way to try again, and never shown as nothing there. What was read before,
  and what someone is typing, stays when a later read fails.
- B403 [12] Pressing a button twice makes one thing, such as one note, one link or one key.
- B404 [12] An open page that couldn't be read again says it isn't up to date and from when what it shows is, and
  that someone is offline when they are. It keeps trying, and the words go once it is fresh.
- B405 [12] What someone moves to with the keyboard is never hidden under the unpublished changes.
- B250 [12] A workspace whose events have started leads its home page with its
  numbers, with the setup steps still left beside them.

## Profile consent

- B57 [7] A profile keeps the latest explicit choice for each purpose with
  its time and source (browser, CRM field, CSV column, API). The most recent
  explicit choice from any source wins for that purpose.
- B58 [7] An event with no browser context (a source connector record, a CSV
  row, a server event without a request, an audience sync) is
  checked against its profile's consent at routing time.
- B209 [7] A known visitor's withdrawal reaches their profile with no event
  after it, a banner replaying an older answer never outdates a newer
  choice, and an opt-out alone (GPC, a GPP US opt-out) denies only the
  purposes it names.
- B59 [8] A source connector can map a field to a purpose (for example a
  HubSpot marketing opt-in to `marketing`), and a CSV import must name a
  consent column or a declared basis before it runs.
- B202 [8] A form's hidden field named in the source settings is filled with
  the anonymous id on submit, and a CRM record carrying that field links to
  the web profile.
