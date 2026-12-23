# Research

What the market and the browsers looked like on 2026-12-20. Facts here age.
Each carries how sure it is. Re-check a fact before a decision leans on it.

Confidence: **primary** means the vendor's or standard body's own page was
read in full. **snippet** means a search result excerpt from that page, not
read in full. **secondary** means vendor blogs or press, not confirmed
upstream.

## Prior art

| Product                              | Model                                                          | Licence                                                                                                      | Strength                                                                                                                                                                                          | Gap this project fills                                                                                                                   |
| ------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Segment (Twilio)                     | SaaS CDP                                                       | closed                                                                                                       | spec everyone copies, huge catalogue, Unify profiles                                                                                                                                              | price by volume, vendor domain, no self-host                                                                                             |
| mParticle, Tealium                   | SaaS CDP, enterprise                                           | closed                                                                                                       | mobile, governance, EventStream server side                                                                                                                                                       | price, weight                                                                                                                            |
| RudderStack                          | warehouse-first CDP                                            | SDKs MIT, server and transformer ELv2 since Sept 2023 (snippet)                                              | Segment-compatible API, many destinations                                                                                                                                                         | not OSI open source, profiles are cloud only                                                                                             |
| Snowplow                             | behavioural data pipeline                                      | Snowplow Limited Use Licence for new core versions, no production use without a commercial licence (snippet) | schemas (Iglu), data quality                                                                                                                                                                      | not a CDP for activation, licence                                                                                                        |
| Jitsu                                | event ingestion to warehouse                                   | MIT (snippet)                                                                                                | simple, self-host, cheap                                                                                                                                                                          | few ad destinations, no profiles                                                                                                         |
| PostHog CDP                          | analytics with realtime destinations                           | MIT core                                                                                                     | Hog functions for transforms and destinations                                                                                                                                                     | tied to PostHog as the store                                                                                                             |
| Server-side GTM, Stape               | tag container on a server                                      | closed, GTM                                                                                                  | marketer UX, Google ecosystem                                                                                                                                                                     | GTM model, no identity or profiles                                                                                                       |
| Google tag gateway                   | first-party serving of Google tags via CDN or sGTM             | closed                                                                                                       | GA 2025-05-08, Google reports +11% signals (snippet)                                                                                                                                              | Google tags only                                                                                                                         |
| Cloudflare Zaraz, Managed Components | edge tag runtime                                               | Managed Components open spec (2022)                                                                          | runs vendor logic off the page                                                                                                                                                                    | Cloudflare only, no profiles                                                                                                             |
| walkerOS (elbwalker)                 | event collection framework, source to collector to destination | MIT (primary)                                                                                                | browser sources, server sources (Express, fetch runtimes, Lambda, Cloud Functions), server destinations (Meta CAPI, GA4 MP, Data Manager, TikTok Events API, warehouses), events wait for consent | no identity or profiles, a bounded in-memory dead letter list (100 by default), no documented durable queue, replay or erasure (primary) |
| Hightouch, Census                    | composable CDP on the warehouse                                | closed                                                                                                       | audiences from warehouse SQL                                                                                                                                                                      | needs a warehouse and a collector                                                                                                        |

Takeaway: walkerOS already covers browser and server collection, consent
gating and server destinations under MIT. No open source project adds a
durable delivery log with per destination status and replay, a
deterministic identity graph with profiles, and erasure on top. That is this
project's gap. Building collection on walkerOS is an open question in
`prd/product.md`.

## Event spec

- Segment's spec has six calls: `identify`, `track`, `page`, `screen`,
  `group`, `alias`. Each message has common fields (`messageId`,
  `anonymousId`, `userId`, `timestamp`, `context`) plus `properties` or
  `traits` (snippet). RudderStack and Customer.io accept the same shape.
  Being compatible lets an existing analytics.js setup switch by changing the
  endpoint and key.

## Browsers

- **Chrome** keeps third-party cookies on by default. Google dropped the
  user choice prompt (April 2025) and retired Privacy Sandbox APIs (October
  2025). CHIPS and FedCM stay. (secondary, consistent across sources)
- **Safari ITP** (primary, webkit.org/tracking-prevention):
  - Script-writeable storage, including cookies set by `document.cookie`, is
    deleted after 7 days without user interaction on the site.
  - After a visit through a decorated link from a classified tracker, cookies
    created in JavaScript on the landing page are capped at 24 hours.
  - Cookies set in an HTTP response through third-party CNAME cloaking or
    "third-party IP address cloaking" are capped at 7 days. A CNAME into the
    site's own domain is not capped. WebKit does not define the IP rule.
- **Safari Link Tracking Protection** strips `gclid`, `fbclid`, `msclkid` in
  Private Browsing, Mail and Messages since Safari 17. `gbraid` and `wbraid`
  survive. (secondary)
- **Safari 27 beta** (Stape, 2026-07-16, inference from beta code): adds
  `twclid`, `si`, `xmt` to stripping, adds Segment, Tealium and LinkedIn
  Insight endpoints to the Advanced Fingerprinting Protection list, and may
  check destination IPs. Only Tealium and `twclid` were confirmed by Stape's
  own tests. (secondary, unconfirmed)

Design consequence: collect on a path of the site's own origin, served by the
site's own infrastructure, and set the identity cookie from the server
response, not from script (D4).

## Vendor APIs

- **Meta Conversions API**: pixel and server events dedup on `event_name`
  plus `event_id`, or on `event_name` plus `fbp` or `external_id` (snippet).
  `fbp`, `fbc`, IP and user agent go unhashed. Email and phone go SHA-256
  hashed after normalising (snippet). From the fbp and fbc page (primary):
  `fbc` is `fb.<subdomainIndex>.<creationTime ms>.<fbclid>`, and without a
  pixel the advertiser may build it from the `fbclid` in the request URL,
  with subdomain index 1 and the time the `fbclid` was first seen, leaving
  the `fbclid` unchanged. `fbp` is `fb.<subdomainIndex>.<creationTime>.<random>`
  and its random part is described as generated by the pixel. The page does
  not say a server may create one.
- **Meta keeps the first copy** (snippet): among duplicates within 48 hours
  of the first receipt, Meta considers only the first, and favours the
  browser copy when both arrive within 5 minutes. `event_time` may be at most
  7 days old or the whole request fails. Purchases may use a 28 day dedup
  window. Meta's Events Manager generates a Conversions API token for users
  with developer rights on the business.
- **TikTok standard events** (snippet): since 2025-05-01 for web,
  `CompletePayment` is `Purchase` and `SubmitForm` is `Lead`. Old names keep
  working and show under the new ones.
- **TikTok Events API** (snippet): dedup needs pixel id, event name and the
  same `event_id` on both paths. Falls back to the `_ttp` cookie when
  `event_id` is missing. Window up to 48 hours. `ttclid` is the click id.
- **GA4 Measurement Protocol** (primary): `client_id` should match the id
  the Google tag generated. "Don't generate a synthetic `session_id`" on the
  server, since that starts a server-only session that may lack source,
  medium and landing page. To inherit session attributes send the matching
  `session_id` within 24 hours of session start. `session_start` and
  `first_visit` are reserved. `/mp/collect` returns 204 even when the payload
  has errors or attribution fails. 25 events per request, 130 kB body,
  backdating up to 72 hours. Since 2026-02-17 it accepts the raw cookie
  values (snippet).
- **Google Data Manager API** (snippet): GA since December 2025. Offline and
  enhanced conversions for leads since v1.2 (August 2025). Full audience
  lifecycle since v1.5 (February 2026), targetable at 100 members. Google
  publishes upgrade mappings from the Google Ads API. No end-of-life date for
  the Google Ads API upload was found.

- **Vendor test facilities**: Meta takes a `test_event_code` and shows the
  events in Events Manager, Test Events, within about 20 minutes (snippet).
  TikTok takes a `test_event_code` from its Test Events tab, and third-party
  guides say live events carrying it are not saved (snippet). GA4 has a
  validation server at `/debug/mp/collect` that returns `validationMessages`,
  since `/mp/collect` reports no errors (snippet). Google Data Manager
  `events.ingest` takes `validateOnly`, which checks the request without
  running it (snippet).

## Audience sync

- **Meta custom audiences** (primary): add with `POST /{audience_id}/users`,
  remove with `DELETE`, full replace with `/usersreplace` in a session. Up
  to 10,000 records per request. Identifiers include email, phone, name,
  location, `MADID` and `EXTERN_ID`, SHA-256 hashed and normalised except
  `MADID` and external ids. Responses report received and invalid counts.
  Changes take up to 24 hours. Custom Audience terms must be accepted. The
  page gives no targeting minimum. Third-party docs say 100 or 1,000
  (secondary, conflicting).
- **Google Data Manager Customer Match** (primary): create a user list, then
  `audienceMembers.ingest` up to 10,000 per request, `removeAll` to clear.
  Email and phone SHA-256 hashed, E.164 phone. Customer Match terms must be
  accepted on ingest. `adUserData` and `adPersonalization` consent is
  optional per request. Targetable at 100 members. Reports match rate
  percentage.
- **TikTok custom audiences** (secondary): the Ads Manager customer file
  needs at least 1,000 entries and accepts hashed or plain email, phone or
  mobile ad id. The Business API docs did not load, so API limits are
  unverified.
- **Read again for step 11, 2026-12-21.**
  - Meta (primary, Graph v27.0): `POST act_{id}/customaudiences` with
    `subtype=CUSTOM` and `customer_file_source`. `/users` takes a form
    `payload` of `schema` and `data` rows, and a `session` with
    `session_id`, `batch_seq` and `last_batch_flag`. `DELETE /users` takes
    the same payload. Email trimmed and lowercased, phone digits with the
    country code. The audience reports `approximate_count_lower_bound`,
    `_upper_bound` and `operation_status`. Terms not accepted is code 200,
    subcode 1870090. `act_{id}?fields=tos_accepted` shows
    `custom_audience_tos: 1` once accepted. Unconfirmed: the create
    response's `id` (one page says it returns success and message), and
    whether `session` is required on `/users`.
  - Google Data Manager (primary): `POST
    v1/accountTypes/GOOGLE_ADS/accounts/{id}/userLists` with
    `displayName` and `ingestedUserListInfo` (`uploadKeyTypes:
    ["CONTACT_ID"]`) returns the list with its `id`.
    `audienceMembers:ingest` and `:remove` name the list as
    `productDestinationId`, with `encoding: HEX`. Ingest carries
    `termsOfService.customerMatchTermsOfServiceStatus` and consent. A list
    reports `sizeInfo`, `membershipStatus` and `matchRatePercentage`. Gmail
    addresses lose dots and `+tags`. Unconfirmed: whether the create body
    wraps the list in a `userList` key, and the error shape.
  - TikTok (SDK, secondary): from its Business API SDK, the paths
    `dmp/custom_audience/file/upload/`, `create/`, `update/` (action
    `APPEND`, `REMOVE` or `REPLACE`) and `get/`, `file_signature` as the
    file's MD5, and every action failing under 1,000 people. The portal
    did not load. Unconfirmed: the response fields `file_path` and
    `custom_audience_id`, the `EMAIL_SHA256` type name, one hash a line
    with no header, and the audience's size field.
- **Segment Engage** (snippet): audiences combine events, traits, computed
  traits and other audiences with "within N days" windows. Real-time and
  batch computation, with batch windows not updating in real time.

## Sources and CRM

- **Meta Conversions API for CRM** (snippet): `action_source`
  `system_generated`, a CRM name in `custom_data`, the Meta lead id as the
  best match key, `event_time` at most 7 days old. Send every lead stage.
- **HubSpot** (snippet): webhook subscriptions on contact, company and deal
  property changes are configured per app. Private apps can use webhooks.
- **Salesforce** (snippet): Change Data Capture over the gRPC Pub/Sub API,
  for example `/data/OpportunityChangeEvent`, with managed subscriptions to
  resume.
- **Shopify** (snippet): checkout tracking only through web pixels, which
  run in a sandbox and wait for the customer's consent before replaying
  events.
- **Shopify app proxy** (snippet): requests through `/apps/...` reach the
  app from the shop's domain, but Shopify removes `Cookie` from the request
  and `Set-Cookie` from the response.
- **HubSpot pulls** (primary, read 2026-12-21): `POST /crm/v3/objects/{contacts|deals}/search`
  works until September 2027 (dated path `/crm/objects/2026-09/...`). At most
  200 a page, 10,000 a query, 5 requests a second. Times come back as ISO UTC
  strings, filters take epoch milliseconds. Deal stage dates are
  `hs_v2_date_entered_{stage}`, a hyphen in the stage id becoming an
  underscore. The legacy `hs_date_entered_*` and `hs_lifecyclestage_*_date`
  stopped being returned on 2024-11-20.
  Unconfirmed, check against a live portal:
  - the same `hs_v2_date_entered_{stage}` for contact lifecycle stages
    (from a community reply, not HubSpot staff).
  - `GET /account-info/v3/details` with a private app token. Its spec lists
    only OAuth. Every HubSpot pull and write calls it first, for the portal id.
  - stage properties needing a Professional or Enterprise plan (knowledge
    base wording). Without them a stage fires nothing, and says nothing.
- **Salesforce** (primary, REST guide v68.0): SOQL at
  `/services/data/vXX.X/query?q=`, up to 2,000 a batch, `done` and
  `nextRecordsUrl` to page. `SystemModstamp` is indexed and catches changes by
  automation too, so it is the cursor. Datetime literals unquoted,
  `2026-01-01T00:00:00Z`. Client credentials at
  `https://<my domain>.my.salesforce.com/services/oauth2/token` give
  `access_token`, `instance_url` and `id` (`.../id/<org>/<user>`). Refresh
  tokens rotate. `Lead.ConvertedDate` and `Opportunity.CloseDate` are dates,
  `Opportunity.LastStageChangeDate` a datetime (API 52.0+).
- **TikTok CRM events** (primary): `event_source: "crm"` with a CRM event set
  id, custom events only, a `lead` object with TikTok's `lead_id` and
  `lead_event_source` (the CRM's name). CRM events older than 90 days are not
  matched. Offline event sets take 28 days.
- **Shopify webhook secret** (unconfirmed): an app's webhooks are signed
  with the app's client secret. Webhooks made in the store admin are signed
  with a secret shown in Settings, Notifications, Webhooks ("signed with an
  ID unique to your store"). The connector takes whichever the merchant
  pastes.
- **Mixpanel GDPR API** (primary, read 2026-12-21, the overview page only,
  its per-endpoint pages 404): `POST https://mixpanel.com/api/app/data-deletions/v3.0/?token=<project token>`
  (eu. or in. for those residencies), `Authorization: Bearer <GDPR OAuth
  token>`, body `{distinct_ids (up to 1999), compliance_type GDPR|CCPA}`.
  The task id is `results[0].tracking_id`. Status by GET on
  `.../v3.0/<id>?token=`: PENDING, STAGING, STARTED, SUCCESS, FAILURE,
  REVOKED, NOT_FOUND, UNKNOWN. Up to 30 days. 1 request a second.
  Unconfirmed: how the OAuth token is made.
- **PostHog person deletion** (primary, read 2026-12-21): find by
  `GET /api/projects/:id/persons/?distinct_id=`, the person's uuid as `id`.
  `DELETE /api/projects/:id/persons/:uuid/?delete_events=true` removes the
  person at once (202) and queues the events. Status by
  `GET .../persons/deletion_status?person_uuid=`, `pending` or `completed`.
  Personal API key as Bearer, us.posthog.com or eu.posthog.com.
  Unconfirmed: the scope (person:write is likely) and the status reply's
  outer shape.
- **HubSpot GDPR delete** (primary, read 2026-12-21):
  `POST /crm/v3/objects/contacts/gdpr-delete` with
  `{objectId: <email>, idProperty: "email"}`, 204. Permanent. An email not
  found is blocklisted. Unconfirmed: the scope it needs and what a missing
  contact returns.
- **No deletion offered** by the Meta, TikTok, GA4 and Google Ads modules,
  so they report not offered. From recall, not read: GA4 has a User
  Deletion API, which takes OAuth rather than the Measurement Protocol
  secret the module holds.
- **BigQuery REST** (primary, read 2026-12-21): `POST
  https://bigquery.googleapis.com/bigquery/v2/projects/{project}/queries` with
  `query`, `useLegacySql: false`, `parameterMode: NAMED`, `queryParameters`,
  `location`, `timeoutMs`. While `jobComplete` is false, `GET
  .../queries/{jobId}` (with `location`). DDL runs the same way. `CREATE TABLE
  IF NOT EXISTS`. `MERGE ... USING (subquery) ON ... WHEN MATCHED THEN UPDATE
  SET ... WHEN NOT MATCHED THEN INSERT (cols) VALUES (...)`, at most two
  mutating DML at once on a table. A query is at most 1,024k characters, a
  request 10 MB, a table 10,000 columns, a column name 300 characters of
  letters, digits and `_`. Service account sign-in: an RS256 JWT with `iss`,
  `scope`, `aud` (the token URL), `iat`, `exp` (at most an hour), posted as
  `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`. Unconfirmed:
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` (seen in a summary only), the
  array parameter shape, `PARSE_TIMESTAMP` with `%E3S`, `JSON_QUERY_ARRAY`
  over a STRING parameter inside `MERGE`, and the error body. Not run against
  a live project.
- **Snowflake SQL API v2** (primary, read 2026-12-21): `POST
  https://<account>.snowflakecomputing.com/api/v2/statements` with
  `statement`, `timeout`, `database`, `schema`, `warehouse`, `role`,
  `bindings` (`{"1": {"type": "TEXT", "value": "..."}}`, not in multi
  statement requests). Headers `Authorization: Bearer`,
  `X-Snowflake-Authorization-Token-Type` (`KEYPAIR_JWT` or
  `PROGRAMMATIC_ACCESS_TOKEN`), `Accept`, `Content-Type`, `User-Agent`. 202
  means still running: poll `statementStatusUrl`. 422 is a SQL error with
  `code`, `message`, `sqlState`. Rows are arrays of strings. Key pair JWT:
  `iss` is `ACCOUNT.USER.SHA256:<base64 sha256 of the DER public key>`, `sub`
  `ACCOUNT.USER`, uppercase, at most an hour. Unquoted identifiers resolve
  uppercase, at most 255 characters. Unconfirmed: the account part of the
  JWT (the docs both drop the part after a dot and say to replace dots with
  hyphens, so we drop it), `value:"k"::TYPE` casts, `FLATTEN` over
  `PARSE_JSON(?)`, `TRY_TO_TIMESTAMP_TZ`, and `ADD COLUMN IF NOT EXISTS` (seen
  in a summary only). Not run against a live account.
- **ClickHouse HTTP** (primary, read 2026-12-21, and run against
  clickhouse-server 26.11 in tests): port 8123, `X-ClickHouse-User` and
  `X-ClickHouse-Key`, `database` URL parameter, `{name:Type}` placeholders
  with `param_name`, `INSERT ... FORMAT JSONEachRow` with the query in the URL
  and rows in the body, an error's status by its code (a 200 can still carry
  one mid-stream). `ReplacingMergeTree` collapses an `ORDER BY` key only on
  merge, so reads that must see an id once use `FINAL`. `async_insert`
  defaults to 1, so the loader sets it to 0 to read its own writes.
  Lightweight `DELETE` waits by default.
- **Not yet read**: TikTok's audience API docs (its SDK was read, see Ad
  vendor APIs), and Better Auth custom role definitions. Check each before
  its module is built.
- **Airbyte** (snippet): connectors are ELv2, the protocol is MIT. Reusing
  connectors would bring ELv2 code into an Apache-2.0 project.

### WooCommerce and Pipedrive, read 2026-12-21

**WooCommerce webhooks** (class-wc-webhook.php on trunk, and woocommerce.com/document/webhooks).
`X-WC-Webhook-Signature` is base64 HMAC-SHA256 of the body as sent, keyed with the secret
(HTML entities decoded). `X-WC-Webhook-Topic` such as `order.created`. Saving a webhook sends an
unsigned `webhook_id=<N>` ping with no WooCommerce headers, which needs a 2xx. `order.created`
fires for pending orders, drafts excluded. `order.updated` fires on any change and on refunds.
Deliveries succeed on 200 to 302, and the seventh failure in a row disables the webhook. Order
fields follow the v3 REST order. Money is decimal text.

**Pipedrive** (pipedrive.readme.io guides and developers.pipedrive.com). A personal token goes in
`x-api-token` on `https://<company>.pipedrive.com`. v2 lists (`/api/v2/deals`, `/api/v2/persons`)
take `updated_since` (RFC 3339 without fractions), `sort_by=update_time`, `limit` up to 500 and
`cursor`, answering `additional_data.next_cursor`, null at the end. A daily token budget per
company and a burst limit per 2 seconds answer 429. Item fields (`emails` and `phones` as
`{value, primary, label}`, `won_time`, `person_id`) come from the v2 schema summary, not read
verbatim.

## Activation

Each vendor's API, read 2026-12-21 from its own docs, with every URL, in
`prd/research/`:

- `engagement-klaviyo-customerio-braze.md`
- `engagement-mailchimp-brevo-dittofeed.md`
- `email-channels.md`: SES, Resend, Postmark, SMTP, and RFC 8058 one-click
  unsubscribe
- `sms-whatsapp-channels.md`: Twilio, Vonage, WhatsApp Cloud API

Umami's features, read 2026-12-23 and set against ours, are in `umami.md` there.
The attribution tools marketers would weigh against Olanva, and its gaps beside them, are
in `attribution-tools.md`.

What shapes the build:

- **No vendor writes a list by email alone.** Klaviyo adds and removes by
  its own profile id, so a sync looks ids up by email first. Braze has no
  list API (cohort import is for partners), so membership is one boolean
  attribute per audience. Dittofeed manual segments only append or replace,
  so it also takes a boolean trait. Mailchimp tags and Customer.io manual
  segments skip people the vendor does not have yet, so they are upserted
  first.
- **Never make a marketable contact.** Braze makes an unknown email a new
  profile already subscribed, so writes use `_update_existing_only`.
  Mailchimp adds with `status_if_new: transactional` and no `status`.
- **Sends are at most once.** SES, Postmark, Twilio, Vonage and WhatsApp
  take no idempotency key, so a retried timeout could send twice. Resend
  (Idempotency-Key) and Dittofeed (messageId) are the exceptions.
- **One-click unsubscribe** (RFC 8058) needs both headers covered by DKIM,
  an https URL, and a POST that needs no cookie or redirect. Mail scanners
  fetch GET links, so only POST unsubscribes. Postmark broadcast streams
  manage their own unsubscribe unless support approves custom headers.
- **WhatsApp** may send only a BSUID (`user_id`) in webhooks as usernames
  roll out, sends only approved templates outside the 24 hour window, and
  reports a marketing opt-out as error 131050 after the send.
- **Webhooks**: SNS (SES) signs with a certificate fetched from an
  amazonaws.com host, Resend uses Svix signatures, Postmark only basic
  auth or a header, Twilio HMAC-SHA1 over the public URL and sorted
  parameters, Vonage an HS256 JWT, WhatsApp `X-Hub-Signature-256`.
  Postmark drops an event on any 4xx but 408 and 429.

- **WhatsApp Business Platform** (snippet): business-initiated messages use
  pre-approved templates in marketing, utility or authentication categories,
  billed per delivered message from Meta's rate card. Pricing changes landed
  2026-08-01 and 2026-10-01. Opt-in rules were not found in these results
  and need checking before build.
- **Dittofeed** (snippet): open source customer engagement, MIT core,
  journeys and broadcasts over email, SMS, WhatsApp, push and Slack,
  self-hostable with Docker Compose. Multi-tenancy and white-labelling are
  commercial.

## Codeless events

- PostHog actions and Heap's visual labeling define events on a live site
  without code, and Heap defines them retroactively over autocaptured
  history (snippet, vendor comparisons).

## Better Auth 1.7.31 and pg-boss 12.43.0, read from installed source 2026-12-21 (primary)

- Organization roles are a comma separated string. A permission check passes
  only if one role alone covers it, so roles do not combine.
- Ids are random strings unless `advanced.database.generateId: "uuid"`.
- `emailAndPassword.disableSignUp` also blocks server-side `signUpEmail`. The
  admin plugin's `createUser` works server-side with no session.
- `getMigrations` (from `better-auth/db/migration`) needs the Kysely path,
  for example a pg `Pool`, and uses its `search_path`.
- API keys are the `@better-auth/api-key` package, user or organization scoped.
- pg-boss has `migrate: false`, exports its construction SQL, and creates
  tables at runtime only for partitioned queues and queue stats.

## PostHog and Mixpanel, from their docs, read 2026-12-21 (primary)

Neither module is verified against a live project. Gaps the docs leave:

- PostHog: CORS on `/i/v0/e/` (the browser part posts JSON, which needs a
  preflight), `$anon_distinct_id` on `$identify`, dedup on `uuid` across
  requests, a limit on event age.
- Mixpanel: CORS on `/track` (the browser part posts a form, which needs no
  preflight), whether `/import` applies Simplified ID Merge, the page view
  event name (`$mp_web_page_view` is the JS library's), `Retry-After` on 429.
- Mixpanel's own pages disagree on `/track`'s content type and on the
  `failed_records` key (`$insert_id` in prose, `insert_id` in the schema).

## Local object storage

MinIO's GitHub repo is archived and its Docker Hub image is gone (checked
2026-12-21). RustFS is S3-compatible, Apache-2.0 and actively released, so
the compose file uses it. Any S3-compatible store works in production.

## Stack, checked 2026-12-20 on the npm registry

next 16.5.3, react 19.3.1, vite 8.4.4, @tanstack/react-router 1.171.0,
@tanstack/react-query 5.108.9, hono 5.0.3, better-auth 1.7.31,
drizzle-orm 0.45.4, zod 4.6.7, tailwindcss 4.3.5, pg-boss 12.43.0,
vitest 5.1.2, @playwright/test 1.66.1, tsdown 0.23.11, turbo 2.11.17.
Node LTS is 26. Better Auth (primary, docs): organization plugin with
invitations and per-organization SSO (OIDC and SAML), API keys with expiry,
permissions, rate limits and organization ownership, a Drizzle adapter for
Postgres, Hono mounting. Custom role definitions were read only in summary
and need checking. No built-in way to force 2FA enrolment.

## Consent and law

- **IAB TCF v2.3** was mandatory from 2026-02-28 (IAB) or 2026-03-01 (Google
  Ad Manager). It adds the disclosed vendors segment. (snippet)
- **Google Consent Mode v2** signals: `ad_storage`, `analytics_storage`,
  `ad_user_data`, `ad_personalization`. Basic mode blocks tags until consent.
  Advanced mode sends cookieless pings on denial. (secondary)
- **EU Digital Omnibus** (proposal, not law): would add a closed list of
  consent-exempt purposes and make machine-readable browser preference
  signals binding on sites. Compromise texts disagree on whether the rule
  moves into the GDPR or stays in ePrivacy Article 5(3). Lawyers expect
  third-party analytics to still need consent. (secondary, conflicting)
- **GPC** (Global Privacy Control) is a legally recognised opt-out signal in
  several US states.

## CMP APIs as the SDK reads them

From each spec or vendor's developer docs, checked 2026-12-21. The browser
SDK's readers follow these, and the e2e stubs replay these payloads. None has
run against a real CMP yet.

- **TCF** `__tcfapi('addEventListener', 2, cb(tcData, success))`, called at
  once and on every change. An answer is `eventStatus` `tcloaded` or
  `useractioncomplete`, not `cmpuishown`. `purpose.consents` is keyed by
  purpose id, a missing key is no consent. With `gdprApplies: false` there is
  no purpose data. TCF 2.3 added disclosed vendors and left this API alone.
- **GPP** `__gpp('addEventListener', cb(event, success))`. Use
  `event.pingData` once `signalStatus` is `ready`. `applicableSections` `[-1]`
  means none applies, `[0]` not yet known. The spec gives each
  `parsedSections` value as an array of segments and IAB's library as one
  object, so the SDK merges either. US sections use `SaleOptOut`,
  `SharingOptOut`, `TargetedAdvertisingOptOut` (usnat v2 and the states) or
  `MspaOptOut` (usnat v3, Nov 2026), 1 meaning opted out. The EU section is
  `PurposeConsent` in the spec, `PurposeConsents` (`boolean[24]`) in the
  library.
- **Google consent mode** has no documented page reader. `gtag` pushes its
  `arguments` to `dataLayer`, so the SDK scans for
  `['consent', 'default' | 'update', {...}]`. Google counts an unset signal as
  granted, the SDK does not. A `default` is the site's assumption, so the SDK
  waits `wait_for_update` (at least 500 ms) for an update before using it,
  and takes only denials from a `default` with a `region`.
- **OneTrust** `OnetrustActiveGroups` is `,C0001,C0002,` and the window event
  `OneTrustGroupsUpdated` fires on load and on change with the ids in
  `detail`. C0002 performance, C0003 functional, C0004 targeting are defaults
  a tenant can rename. The event fires before the banner is answered too, so
  the SDK counts the groups as an answer only once `IsAlertBoxClosed()` is
  true or they hold more than C0001. Unverified against a live tenant.
- **Cookiebot** `Cookiebot.consent.{preferences, statistics, marketing}` and
  the window events `CookiebotOnConsentReady`, `CookiebotOnAccept`,
  `CookiebotOnDecline`. Taken from Cybot's GitHub doc and the shipped
  `uc.js`, since the developer page refused automated fetches. Unverified.
- **GPC** is `Sec-GPC: 1` exactly, never `0`, and
  `navigator.globalPrivacyControl`.
- GPP sections the SDK does not read (Canada, the deprecated uspv1) grant
  nothing. Off by default in Chrome and Safari, on
  in Firefox private windows.

## Ad vendor APIs, read 2026-12-21 (primary)

What the step 5 modules rely on. Meta pages were read through a summariser and
checked against Meta's Node SDK (facebook-nodejs-business-sdk 27.0.1).

**Meta Conversions API.** `POST graph.facebook.com/v27.0/{pixel}/events?access_token=`
with `{data, test_event_code?}`. Per event: `event_name`, `event_time` (seconds),
`event_id`, `action_source`, `event_source_url`, `user_data`, `custom_data`. Website
events need `event_source_url` and `user_data.client_user_agent`. Hash `em ph fn ln ge
db ct st zp country external_id` (SHA-256 hex). Never hash `client_ip_address`,
`client_user_agent`, `fbc`, `fbp`. Phone is digits with the country code and no plus.
`fbc` is `fb.1.{creation ms}.{fbclid}`. Purchase needs `value` and `currency`. At most
1,000 events a request. An event older than 7 days fails the whole request. Errors are
Graph errors (`error.code`). Codes 1, 2, 4, 17, 341 and 368 are temporary. Dedup with
the pixel is `event_id` equal to the pixel's `eventID` and the same name, for 48 hours.

**Meta pixel.** Loads `connect.facebook.net/en_US/fbevents.js`. `fbq('init', id, user)`
then calls. PageView is only sent by an explicit `fbq('track','PageView')`.
`fbq('track', name, data, {eventID})` and `fbq('trackCustom', ...)` for other names.
`fbq('set','autoConfig',false,id)` before init stops its automatic events.
`fbq('consent','revoke'|'grant')` pauses and resumes sending. The pixel hashes the
advanced matching values in `init` itself.

**TikTok Events API 2.0.** `POST business-api.tiktok.com/open_api/v1.3/event/track/`,
header `Access-Token`. Body `{event_source:"web", event_source_id: pixel code, data,
test_event_code?}`. Per event `event`, `event_time` (seconds), `event_id`,
`user{email, phone, external_id (SHA-256), ttclid, ttp, ip, user_agent}`, `page{url,
referrer}`, `properties{value, currency, content_type, contents[{content_id, price,
quantity, content_name}], order_id}`. Phone is E.164 with the plus before hashing. A
reply is `{code, message}` and any code other than 0 is a failure, even on HTTP 200.
40100 and 50000+ and 60001 are temporary. At most 1,000 events a request. Standard web
events: AddPaymentInfo, AddToCart, AddToWishlist, CompleteRegistration, Contact,
InitiateCheckout, Lead, Purchase, Search, StartTrial, Subscribe, ViewContent.

**TikTok pixel.** Loads `analytics.tiktok.com/i18n/pixel/events.js`. `ttq.load(id)`,
`ttq.page()`, `ttq.track(name, props, {event_id})`, `ttq.identify({email,
phone_number, external_id})` (raw or SHA-256). `ttq.holdConsent()` before load queues
events until `grantConsent()`. `revokeConsent()` drops them.

**GA4 Measurement Protocol.** `POST google-analytics.com/mp/collect?measurement_id=&
api_secret=` with `{client_id, user_id?, timestamp_micros, consent{ad_user_data,
ad_personalization}, events[{name, params}]}`. Since 2026-02-17 the whole `_ga`
cookie value is a valid `client_id`. It always answers 204, so a bad payload is silent.
`/debug/mp/collect` returns `validationMessages`. 25 events a request, names up to 40
characters, timestamps up to 72 hours back. Do not invent a `session_id`.

**gtag.** Loads `googletagmanager.com/gtag/js?id=&l=` (`l` names the data layer).
`gtag('config', id, {send_page_view:false})` stops the automatic page view.
`gtag('event', name, params)`. `gtag('consent', 'default'|'update', {...})`.
Google Ads: `gtag('event','conversion',{send_to:'AW-ID/LABEL', value, currency,
transaction_id})`, with `gtag('set','user_data',{sha256_email_address,
sha256_phone_number})` for enhanced conversions (phone E.164 with plus).

**Google Data Manager API.** `POST datamanager.googleapis.com/v1/events:ingest`, OAuth
scope `.../auth/datamanager`. Body `{destinations[{operatingAccount{accountType:
"GOOGLE_ADS", accountId}, loginAccount, productDestinationId: conversion action id}],
events[{eventTimestamp, transactionId, conversionValue, currency, eventSource:"WEB",
adIdentifiers{gclid, gbraid, wbraid}, userData{userIdentifiers[{emailAddress} |
{phoneNumber}]}}], consent{adUserData, adPersonalization}, encoding:"HEX",
validateOnly?}`. Paired with the tag, `transactionId` is required and dedups. One bad
event fails the whole request (fast fail) and the error's field path names its index.
UNAVAILABLE, INTERNAL, DEADLINE_EXCEEDED, ABORTED and RESOURCE_EXHAUSTED retry.
2,000 events a request.

**LinkedIn Conversions API** (learn.microsoft.com, updated 2026-11-16).
`POST https://api.linkedin.com/rest/conversionEvents` with `X-RestLi-Method: BATCH_CREATE`,
`Linkedin-Version: 202611` and `X-Restli-Protocol-Version: 2.0.0`, body `{elements}`, up to
5,000. Each event: `conversion` (`urn:lla:llaPartnerConversion:<rule id>`),
`conversionHappenedAt` in ms within 90 days, `conversionValue {currencyCode, amount}` with
amount a decimal string, `eventId` for dedup, and `user.userIds` (`SHA256_EMAIL`,
`SHA256_PHONE` digits without `+`, `LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID`,
`PLAINTEXT_IP_ADDRESS` IPv4) or `userInfo` with a first and last name pair (hashed names
lowercase without spaces or punctuation). One bad event fails the batch with a `batchIndex`.
OAuth `rw_conversions`, tokens last 60 days. No test mode. The dedup page was a 404.

**Microsoft Ads Conversions API** (learn.microsoft.com, updated 2026-12-04).
`POST https://capi.uet.microsoft.com/v1/<tagId>/events`, `Authorization: Bearer <token>` from
the UET tag's Conversions API setting. Body `{data, continueOnValidationError,
dataProvider}`, up to 1,000. `eventType` `pageLoad` (needs `eventSourceUrl`) or `custom`,
`eventTime` in seconds within 90 days, `eventId` and `eventName` for dedup with the tag.
`userData`: `em` (trim, drop dots and `+alias` before the `@`, lowercase, SHA-256), `ph`
(E.164 with `+`, SHA-256), `externalId`, `msclkid` without hyphens, `clientIpAddress`,
`clientUserAgent`. `customData`: `value`, `currency`, `transactionId`, `items`, `searchTerm`.
Errors name events by `index` in `error.details`, warnings with `isWarning`. No test mode.

**Snap Conversions API v3** (developers.snap.com, Conversions API pages, read 2026-12-22).
`POST https://tr.snapchat.com/v3/<pixelId>/events?access_token=<token>`, a long-lived token
from Ads Manager, Business Details, Conversions API Tokens (organization admin). Body `{data}`,
up to 2,000. Each event: `event_name` from a fixed list (`PURCHASE`, `ADD_CART`,
`VIEW_CONTENT`, `START_CHECKOUT`, `ADD_BILLING`, `SIGN_UP`, `SEARCH`, `PAGE_VIEW`,
`SUBSCRIBE`, `START_TRIAL`, `ADD_TO_WISHLIST`, `LIST_VIEW`, `LOGIN`, `CUSTOM_EVENT_1` to `_5`
and others), `action_source` `WEB`, `OFFLINE` or `MOBILE_APP`, `event_time` in s or ms within 7
days, `event_id` matching the pixel's `client_dedup_id`, `event_source_url` (required for web).
`user_data`: `em` (trim, lowercase), `ph` (country code, digits only), `fn`, `ln`, `external_id`
SHA-256, and unhashed `client_ip_address`, `client_user_agent`, `sc_click_id` (the `ScCid` URL
parameter) and `sc_cookie1` (the pixel's `_scid` cookie). A web event needs `em`, `ph` or the IP
with the user agent. `custom_data`: `value` and `currency` (required for `PURCHASE`),
`order_id`, `content_ids`, `contents {id, quantity, item_price}`, `num_items` as a string,
`search_string`. `data_processing_options` `["LMU"]` for limited use. Success is
`{"status":"VALID"}`. `POST .../events/validate` checks events without counting them, an
invalid batch answering 400 with `event_logs` naming each event by index with `error_msgs`. A
production error body is not documented. Rate limit figures on the page contradict each other.

**Pinterest Conversions API** (pinterest/api-description v5 OpenAPI 5.32.0, `events/create`,
read 2026-12-22. The developer site renders in the browser only).
`POST https://api.pinterest.com/v5/ad_accounts/<adAccountId>/events`, `Authorization: Bearer`
with a conversion token from Ads Manager (or OAuth `ads:write`). `?test=true` marks a test
request. Body `{data}`, 1 to 1,000 events. Each needs `event_name`, `action_source` (`web`,
`offline`, `app_android`, `app_ios`), `event_time` in seconds, `event_id` (dedups with the tag)
and `user_data`. Names: `add_payment_info`, `add_to_cart`, `add_to_wishlist`, `checkout`,
`contact`, `custom`, `customize_product`, `find_location`, `initiate_checkout`, `lead`,
`page_visit`, `schedule`, `search`, `signup`, `start_trial`, `submit_application`, `subscribe`,
`view_category`, `view_content`, `watch_video` and app events. `user_data` needs `em`,
`hashed_maids`, or the IP with the user agent. Hashed fields are lists of SHA-256: `em`
(lowercase), `ph` (digits with country code), `fn`, `ln`, `external_id` and others. Plain:
`client_ip_address`, `client_user_agent`, `click_id` (the `_epik` cookie or the `epik` URL
parameter). `custom_data`: `currency`, `value` as a string, `content_ids`, `contents {id,
item_price as a string, quantity}`, `num_items`, `order_id`, `search_string`. `opt_out` marks an
opted out visitor. 200 answers `{num_events_received, num_events_processed, events}` with a
`status` and `error_message` per event, in order. Errors are `{code, message}`. 5,000 calls a
minute per ad account. No event age limit is stated.

**Amplitude HTTP V2** (amplitude.com docs, updated 2026-11-04). `POST /2/httpapi` on
`api2.amplitude.com` or `api.eu.amplitude.com`, body `{api_key, events, options.min_id_length}`,
up to 2,000 events and 1 MB. `insert_id` dedups for 7 days per device, `time` in ms,
`$identify` with `user_properties.$set` sets traits. A 400 names bad events in
`events_with_invalid_fields` and `events_with_missing_fields` and refuses the request. 429 asks
for a 30 second pause. No test mode.

**Normalising differs by vendor.** Meta phones have no plus, everyone else's do. Google
also strips dots from gmail addresses (Data Manager also strips a `+tag`).

**CSP hosts.** Meta: `connect.facebook.net` (script), `www.facebook.com` (img).
TikTok: `analytics.tiktok.com` (script, img, connect). Google: `www.googletagmanager.com`
(script), `*.google-analytics.com` and `*.g.doubleclick.net` (img, connect), and for Ads
`www.googleadservices.com` and `googleads.g.doubleclick.net`.

## Identity resolution

- Segment Unify's rules (snippet): a priority order of identifier types, a
  limit of values per identifier type per profile, and a blocklist of junk
  values. When a profile is at a limit, no further merges happen but events
  still resolve to it. Up to 1,000 identifier mappings per profile. Tightening
  rules does not rewrite existing profiles. Cyclic merges inflate profiles.

## Sources

- https://www.rudderstack.com/docs/get-started/rudderstack-open-source/license/
- https://docs.snowplow.io/docs/licensing/limited-use-license-faq/
- https://jitsu.com/tos
- https://posthog.com/docs/cdp/destinations
- https://blog.cloudflare.com/zaraz-open-source-managed-components-and-webcm/
- https://developers.google.com/tag-platform/tag-manager/gateway
- https://support.google.com/google-ads/answer/16214371
- https://webkit.org/tracking-prevention/
- https://stape.io/news/safari-27-update-tracking-protection
- https://ppc.land/safari-is-quietly-killing-your-gclid-and-here-is-the-fix/
- https://privacysandbox.google.com/blog/update-on-plans-for-privacy-sandbox-technologies
- https://developers.facebook.com/docs/marketing-api/conversions-api/deduplicate-pixel-and-server-events
- https://developers.facebook.com/docs/marketing-api/conversions-api/best-practices
- https://ads.tiktok.com/help/article/event-deduplication
- https://developers.google.com/analytics/devguides/collection/protocol/ga4/use-cases
- https://developers.google.com/analytics/devguides/collection/protocol/ga4/changelog
- https://developers.google.com/ads/blog/posts/2025/12/the-data-manager-api-is-now-generally
- https://developers.google.com/data-manager/api/reference
- https://support.google.com/admanager/answer/10076805
- https://osborneclarke.com/insights/digital-omnibus-reshapes-eu-cookie-rules-leaves-banner-fatigue-largely-intact
- https://www.heuking.de/en/news-events/newsletter-articles/detail/cookie-consent-under-the-digital-omnibus-planned-changes-and-technical-implementation.html
- https://www.twilio.com/docs/segment/connections/spec/common
- https://www.twilio.com/docs/segment/unify/identity-resolution/identity-resolution-settings
- https://www.twilio.com/docs/segment/unify/product-limits
- https://github.com/elbwalker/walkerOS
- https://www.walkeros.io/docs/
- https://www.walkeros.io/docs/destinations/
- https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/fbp-and-fbc
- https://developers.google.com/analytics/devguides/collection/protocol/ga4/sending-events
- https://developers.google.com/analytics/devguides/collection/protocol/ga4/reference
- https://developers.google.com/analytics/devguides/collection/protocol/ga4/validating-events
- https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest
- https://developers.facebook.com/docs/marketing-api/audiences/guides/custom-audiences
- https://developers.google.com/data-manager/api/devguides/audiences/google-ads/customer-match
- https://ads.tiktok.com/help/article/customer-file
- https://www.twilio.com/docs/segment/engage/audiences
- https://developers.facebook.com/docs/marketing-api/conversions-api/conversion-leads-integration
- https://developers.hubspot.com/docs/api-reference/latest/webhooks/guide.md
- https://developer.salesforce.com/docs/platform/change-data-capture/guide/cdc-subscribe-pubsub-api.html
- https://shopify.dev/docs/apps/build/marketing-analytics/pixels
- https://docs.airbyte.com/community/licenses/
- https://developers.facebook.com/docs/whatsapp/pricing
- https://raw.githubusercontent.com/dittofeed/dittofeed/main/README.md
- https://shopify.dev/docs/apps/build/online-store/app-proxies/authenticate-app-proxies
- https://posthog.com/compare/posthog-vs-heap
- https://www.better-auth.com/docs/plugins/organization
- https://www.better-auth.com/docs/plugins/sso
- https://www.better-auth.com/docs/plugins/api-key
- https://www.better-auth.com/docs/adapters/drizzle
- https://www.better-auth.com/docs/integrations/hono
- https://developers.facebook.com/docs/marketing-api/conversions-api/using-the-api
- https://ads.tiktok.com/help/article/tiktok-events-manager-monitor-and-diagnose
- https://ads.tiktok.com/help/article/how-to-adopt-tiktoks-updated-standard-events
- https://developers.facebook.com/docs/marketing-api/conversions-api/get-started
- https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/server-event
- https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversions-api
- https://learn.microsoft.com/en-us/linkedin/marketing/integrations/ads-reporting/conversions-api-schema
- https://learn.microsoft.com/en-us/advertising/guides/uet-conversion-api-integration
- https://amplitude.com/docs/apis/analytics/http-v2
- https://amplitude.com/docs/apis/analytics/identify

**Offline conversions** (read 2026-12-22).

- Google Data Manager `eventSource`: `WEB`, `APP`, `IN_STORE`, `PHONE`, `MESSAGE`, `OTHER`.
  Required for offline conversions, any valid value. Store sales as such (`STORE_SALES` actions)
  are for accounts on an allowlist and need `eventLocation.storeId`. Call conversions
  (`UPLOAD_CALLS`) need the call's start time. Olanva sends to an action imported from clicks.
- Meta `action_source`: `email`, `website`, `app`, `phone_call`, `chat`, `physical_store`,
  `system_generated`, `business_messaging`, `other`. `event_time` up to 7 days old, else the
  whole request is refused. The offline events page adds that store sales go within 62 days of the
  sale, without saying that the 7 days do not apply. Offline events are deduplicated only with each
  other, by `order_id`, within 7 days.
- Snapchat `action_source` `OFFLINE`, needing `em`, `ph` or `madid`. The 7 days are for web and app
  events. An offline one over 62 days old gets a warning and is still processed.
- LinkedIn and Microsoft's UET Conversions API have no offline marker. Both take 90 days.
- TikTok (business-api.tiktok.com/portal/docs, setup-guide-for-offline and
  report-app-web-offline-or-crm-events, read in a browser): `event_source` `offline` with an
  Offline Event Set ID on the same `/event/track/`. Standard events only, the same set as the web's.
  `user` takes `email` and `phone`, hashed. `ttclid`, `ttp`, `external_id`, `ip` and `user_agent` are
  listed as for other sources, and `limited_data_use` as for web and app events. `test_event_code`
  works. Deduplicated by set, event and `event_id` within 48 hours. No age limit is stated there.
  LiveRamp's guide gives 28 days for an offline conversion rule, and has the token made in the event
  set's own Settings tab.
- Pinterest's pages render in a browser only and were not read this time.

**Refunds** (read 2026-12-22).

- Shopify `refunds/create` carries the Refund resource: `id`, `order_id`, `created_at`,
  `transactions[]` with `kind`, `status`, `amount` and `currency`. It has no customer. `kind`
  `refund` is money returned. Values of `status` are not listed, and samples show `success`.
- Stripe `refund.created` has a Refund: `amount` in the smallest unit, `currency`, `payment_intent`,
  `status` (`requires_action`, `pending`, `succeeded`, `failed`, `canceled`) and no customer.
  `charge.refunded` fires for partial refunds too, with the total so far. A charge no longer names
  its invoice, so a refund of a subscription's payment may find no order.
- WooCommerce orders list `refunds[]` with `id`, `reason` and `total` as a minus
  (class-wc-rest-orders-v2-controller.php on trunk).

**Ad costs from more platforms** (read 2026-12-22).

- LinkedIn `GET /rest/adAnalytics?q=analytics` takes `pivot=CAMPAIGN`, `timeGranularity=DAILY`,
  `dateRange=(start:(year,month,day),end:(..))` and `accounts=List(urn)` with the urn's colons
  encoded. `costInLocalCurrency` comes as text. There are no pages, and at most 15,000 rows. The
  currency is on `/rest/adAccounts/{id}`, names on `/adCampaigns?ids=List(..)`. Tokens last 60 days
  and only some partners can renew them (ads-reporting, authorization-code-flow, learn.microsoft.com).
- TikTok's docs need a browser. Names are from Airbyte's source-tiktok-marketing manifest and
  Singer's tap-tiktok-ads (secondary). `report/integrated/get/` with `report_type=BASIC`,
  `data_level=AUCTION_CAMPAIGN`, JSON text for `dimensions` and `metrics`, rows in `data.list`, count
  in `page_info.total_number`, at most 30 days with a daily dimension. The currency is on
  `advertiser/info/`. Mistakes come as HTTP 200 with a `code`.
- Microsoft Advertising's report needs a developer token and an Azure app, and a refresh token that
  is replaced on each use. The report is a zipped file fetched after polling. Not built. A file
  exported from Microsoft Advertising does the same with no setup (B272).
- Link tags. LinkedIn fills `{{CAMPAIGN_NAME}}` (linkedin.com/help/lms/answer/a5968064) and TikTok
  `__CAMPAIGN_NAME__` (ads.tiktok.com, About UTM Parameters). Microsoft's auto-tagging adds five utm
  tags by itself (help.ads.microsoft.com 60125).

**ChatGPT Ads** (primary, developers.openai.com/ads and its openapi.json, read 2026-12-23).

- `POST https://bzr.openai.com/v1/events?pid=` with a bearer key made for the pixel. Up to 1,000
  events, and one bad event fails them all. `validate_only: true` checks without saving. Events are at
  most 7 days old and 10 minutes ahead. The answers, errors and limits aren't documented.
- Amounts are whole numbers in the currency's smallest unit. `data.type` is `contents` for shopping,
  `customer_action` for leads and sign ups, `plan_enrollment` for trials and subscriptions. There is
  no order id field. A custom event has a lowercase name of up to 64 characters.
- Matching lists hold at most 3 values, hashed after trimming: emails lowercase, phones as digits with
  no plus, names with no spaces or punctuation, ids as they are. `obref` is the `__obref` cookie, unhashed.
- `oppref` is the click id, on the address and in `__oppref` for 30 days. Duplicates are told by pixel,
  event name and event id, and the first counts.
- The pixel is `oaiq`, a queue with `q`. It takes `consent`, `init` and `measure`, and tracks nothing by
  itself that is documented.
- Costs: `GET https://api.ads.openai.com/v1/ad_account/insights`, `spend` in whole currency units,
  `limit` up to 2,000 and `after` with `last_id`. The currency and time zone are on `/ad_account`.
- Links can carry `{campaign_id}`, `{ad_id}` and `{oppref}`. The docs tag them `utm_source=openai` and
  `utm_medium=paid`. No macro for the campaign's name was found, so campaigns are matched by id.

**WhatsApp Business Platform** (primary, developers.facebook.com, read 2026-12-23).

- An address is checked with `GET ?hub.mode=subscribe&hub.verify_token=&hub.challenge=`, answered 200
  with the challenge. Posts are signed `X-Hub-Signature-256: sha256=<hex>`, HMAC-SHA256 of the body with
  the app secret. Anything but 200 is tried again for up to 7 days, and can come twice.
- Messages are in `entry[].changes[].value.messages[]` with `from`, `from_user_id`, `id`, `timestamp` in
  seconds as text, and `text.body`. Names are in `contacts[].profile.name`. Since April 2026 someone
  with a username may come with `from_user_id` and no `from`.
- A message from an ad has `referral` with `source_type`, `source_id` (the ad), `headline` and
  `ctwa_clid`. The full list of its fields, and when `ctwa_clid` is missing, wasn't found.
- Conversions for these go to `/{dataset}/events` with `action_source` `business_messaging`,
  `messaging_channel` `whatsapp`, `whatsapp_business_account_id` and `ctwa_clid`, under names such as
  `LeadSubmitted`, `QualifiedLead` and `Purchase`. It needs `whatsapp_business_manage_events`. Whether a
  website's dataset takes them, and how old they may be, isn't stated.
- An ad's `campaign` is a field of the ad. Which permission reads it isn't stated.
