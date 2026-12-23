# Engagement destinations: Klaviyo, Customer.io, Braze

All sources read 2026-12-21, vendor docs only. "Not stated" means the pages listed did not say, not that the feature is absent.

## Klaviyo

Sources (read 2026-12-21):

- K1 https://developers.klaviyo.com/llms.txt (index, revision 2026-10-15, base host)
- K2 https://developers.klaviyo.com/en/docs/rate_limits_and_error_handling (lastUpdated 2026-10-13)
- K3 https://developers.klaviyo.com/en/docs/api_versioning_and_deprecation_policy
- K4 https://developers.klaviyo.com/en/reference/{get_accounts, create_or_update_profile, get_profiles, bulk_import_profiles, get_bulk_import_profiles_job, get_lists, create_list, add_profiles_to_list, remove_profiles_from_list, create_event, bulk_create_events, request_profile_deletion}
- K5 https://developers.klaviyo.com/en/docs/collect_email_and_sms_consent_via_api
- K6 https://developers.klaviyo.com/en/docs/use_klaviyos_bulk_profile_import_api
- K7 https://developers.klaviyo.com/en/docs/filtering_

**1. Auth and versioning**

- Base `https://a.klaviyo.com`, single global host, no regional variants (K1 "Every endpoint is served from https://a.klaviyo.com").
- `Authorization: Klaviyo-API-Key <private key>`. Private keys are scoped (e.g. `profiles:write`, `lists:write`).
- `revision: 2026-10-15` header is required on every call (latest stable). `.pre` suffix is beta, not for production (K3).
- JSON:API. Send `accept: application/vnd.api+json` and `content-type: application/vnd.api+json` (curl examples in K4). 415 if wrong (K2).
- Revision lifecycle is stable 1 year, deprecated 1 more, retired at 2 years (K3).

**2. Credential check**

- `GET /api/accounts` "test if a Private API Key belongs to the correct account" (K4 get_accounts). It needs `accounts:read` and is rate limited at 1/s, 15/m.
- A bad or missing key returns 401. A valid key missing the scope returns 403 (K2 table). So a 403 here does not mean a bad key.

**3. Upsert profile by email or external_id**

- Single, sync: `POST /api/profile-import`. 201 if created, 200 if updated. 75/s, 750/m, 100KB payload, scope `profiles:write`.

```json
{"data":{"type":"profile","attributes":{"email":"a@example.com","external_id":"u_123",
  "phone_number":"+15005550006","properties":{"plan":"pro"}}}}
```

Identifiers are `email`, `phone_number`, `external_id`, `id`. `null` clears a field, omitted leaves it. `meta.patch_properties` supports `append`, `unappend`, `unset` (K4).

- Bulk, async: `POST /api/profile-bulk-import-jobs`. Up to 10,000 profiles, 5MB total, 100KB per profile. 10/s, 150/m. Returns 202 with a job. Poll `GET /api/profile-bulk-import-jobs/{id}` (`status` queued, processing, complete, cancelled, plus `completed_count`, `failed_count`). Errors at `GET /api/profile-bulk-import-jobs/{id}/import-errors` (K4, K6).
- K6 says the bulk import does not clear a field when sent `null` and "doesn't change consent".

**4. List membership**

- Find by name: `GET /api/lists?filter=equals(name,"CDP: VIP")` (filter ops `any`, `equals` on `name`). Max 10 per page, cursor pagination. 75/s, 750/m.
- Create: `POST /api/lists` `{"data":{"type":"list","attributes":{"name":"CDP: VIP"}}}`. Rate 10/s, 150/m, **150/day**. `opt_in_process` defaults to the account setting. Whether duplicate names are rejected is not stated.
- Add: `POST /api/lists/{id}/relationships/profiles` with body `{"data":[{"type":"profile","id":"01H..."}]}`. Max 1000 per call. 10/s, 150/m. Returns 204.
- Remove: `DELETE /api/lists/{id}/relationships/profiles`, same body shape, max 1000. "Removing a profile from a list will not impact the profile's consent status or subscription status" (K4).
- **Both take Klaviyo profile ids, not emails.** Email to id options:
  - `GET /api/profiles?filter=any(email,["a@x.com","b@x.com"])&page[size]=100` (max page size 100). Single or double quotes are both accepted. String comparisons are case-sensitive unless an endpoint says otherwise (K7), so normalise email case consistently on our side. The max number of values in `any(...)` is not stated.
  - `POST /api/profile-import` returns the id (one call per person).
  - For adds only, the bulk import job takes `data.relationships.lists.data:[{"type":"list","id":"..."}]` and adds every imported profile to that list by email, async (K6 "Sync list(s) to Klaviyo").
- Consent on add. K5 says you "can use the Add Profile to List endpoint to add a profile to a list without subscribing them" and the profile keeps a consent status of `NEVER_SUBSCRIBED`. K6 says the bulk import job "will not update the consent status for profiles". K5 describes the list's opt-in process (double opt-in) only for Subscribe Profiles (`/api/profile-subscription-bulk-create-jobs`), which we must not call. Whether opt-in settings have any effect on Add Profiles to List is not stated.

**5. Events**

- Single: `POST /api/events`. 350/s, 3500/m. Returns 202 "validated and submitted for processing", so the event is not necessarily processed yet. This call also upserts the profile.

```json
{"data":{"type":"event","attributes":{"time":"2026-12-01T10:00:00+00:00","unique_id":"evt_abc",
  "properties":{"plan":"pro"},
  "metric":{"data":{"type":"metric","attributes":{"name":"Plan Upgraded"}}},
  "profile":{"data":{"type":"profile","attributes":{"email":"a@example.com"}}}}}}
```

`time` is ISO 8601, truncated to the second, between 1990 and now plus 1 year. `unique_id` dedupes per profile and metric. If it is absent, the dedupe key is the time to the second, so you get one event per profile per metric per second. `backfill: true` records without triggering flows. Limits are 400 properties, 100KB per string, 5MB payload (K4, K2).

- Bulk: `POST /api/event-bulk-create-jobs`. Up to 1,000 events, 5MB. 10/s, 150/m. Shape is grouped per profile, `data.attributes["events-bulk-create"].data[] = {type:"event-bulk-create", attributes:{profile:{data:{...}}, events:{data:[{type:"event",attributes:{...}}]}}}` (K4).

**6. Deletion**

- `POST /api/data-privacy-deletion-jobs`. Scope `data-privacy:write`. 3/s, 60/m. Returns 202. "The deletion occurs asynchronously" and every profile matching the identifier is deleted.

```json
{"data":{"type":"data-privacy-deletion-job","attributes":{"profile":{"data":{"type":"profile",
  "attributes":{"email":"a@example.com"}}}}}}
```

- **No status API.** The Data Privacy resource has exactly 1 endpoint (K1). Completion shows only on the Deleted Profiles page in the UI.
- Doc conflict. The text says "If multiple identifiers are provided, we will return an error", but the page's own example sends `id`, `email` and `phone_number` together. Send exactly one.

**7. Rate limits and errors (K2)**

- Per-account fixed windows, burst (1s) and steady (1m). Tiers are XS 1/s 15/m, S 3/s 60/m, M 10/s 150/m, L 75/s 700/m, XL 350/s 3500/m.
  - Doc conflict. The guide says L steady is 700/m, while the endpoint pages for L-class calls (profile-import, get_lists, get_profiles) say 750/m. Trust the per-endpoint value or just honour headers.
- Non-429 responses carry `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` (steady window). A 429 instead carries `Retry-After` (int seconds). "Immediate retries will always receive a 429."
- Retry 429 and 503 with exponential backoff plus jitter (K2 recommends exactly those two). 500 is listed as a server error, and retrying it is a judgement call not covered by the docs.
- Error body: `{"errors":[{"id":"...","status":400,"code":"invalid","title":"Invalid input.","detail":"...","source":{"parameter":"include"},"meta":{}}]}`.
- Global payload cap 5MB decompressed.

**8. PII format**

- Plaintext email and phone in requests. `phone_number` must be E.164 (K4). Klaviyo exposes `hashed_email` as SHA-256 of the trimmed, lowercased email and `hashed_phone_number` as digits only, but only as read fields. Whether Klaviyo itself lowercases or trims inbound emails is not stated.

## Customer.io

Sources (read 2026-12-21):

- C1 https://docs.customer.io/integrations/api/customerio-apis (updated 2026-12-09)
- C2 https://docs.customer.io/integrations/api/send-data (updated 2026-12-15)
- C3 https://docs.customer.io/integrations/api/limits
- C4 https://docs.customer.io/accounts/settings/managing-credentials
- C5 Track API OpenAPI https://docs.customer.io/files/journeys-track.json
- C6 combined OpenAPI (App API) https://docs.customer.io/openapi.json

**1. Auth and regions**

- Use the **Track API** for a direct integration. C2 says "Use the Track API when you integrate directly". Pipelines is Segment-style and lax by default (200 even for bad keys unless `X-Strict-Mode: 1`).
- Hosts (C1):
  - Track `https://track.customer.io` (US), `https://track-eu.customer.io` (EU).
  - App `https://api.customer.io` (US), `https://api-eu.customer.io` (EU).
  - Pipelines `https://cdp.customer.io/v1`, `https://cdp-eu.customer.io/v1`.
- US Track redirects EU traffic, but "data could be logged in the US", so pick the region explicitly.
- `Authorization: Bearer sk_...`. One private key "grants access to all of our APIs" (Track, App, Pipelines). The key prefix encodes the region, `sk_us_` or `sk_eu_` (C4).
  - Legacy Track credentials use Basic `site_id:api_key`. A private key sent with Basic is rejected (C4).
  - If the workspace routes Track data to outside destinations, a key without an integration source gets 403 (C5 securitySchemes).
- No API version header. Versions are in the path (`/api/v1`, `/api/v2`, App `/v1`).

**2. Credential check**

- `GET https://track.customer.io/api/v1/accounts/region` returns `{url, region, environment_id}`. It works against either regional host. 401 means bad credentials, 403 means a public `pk_` key (C5).

**3. Upsert person**

- v1 single: `PUT /api/v1/customers/{identifier}`, where the identifier is `id`, `email` or `cio_<cio_id>` (percent-encode `+` and `@`, C1). Attributes go top level. Returns 200 `{}`.

```json
{"email":"a@example.com","plan":"pro","_timestamp_ms":1764583200000}
```

- Reserved keys are `unsubscribed` and `cio_subscription_preferences` (subscription state), so never send them from trait sync. Also `created_at`, `_update`, `_timestamp`, `_timestamp_ms` (ordering) (C5).
- Email is the path identifier only if email-as-identifier is enabled in the workspace (default on in new workspaces).
- Email is case-insensitive in email-identified workspaces.
- Changing `id` or `email` later requires addressing by `cio_id`.
- Sending a new `id` with an existing email updates that person, it does not create a new one.
- v2 batch: `POST /api/v2/batch`. Under 500KB total, each op 32KB or less. No item-count cap stated. 200, or 207 with `errors[].batch_index` for partial failure.

```json
{"batch":[{"type":"person","action":"identify","identifiers":{"email":"a@example.com"},
  "attributes":{"plan":"pro"}}]}
```

`identifiers` is exactly one of `id`, `email`, `phone`, `cio_id`. Per-op `bulk:true` lowers priority for backfills.

- Limits: id 150 bytes, attribute name 150 bytes, attribute value 1000 bytes, 300 attributes per v1 identify (C3).

**4. Manual segment membership**

- Find by name: `GET https://api.customer.io/v1/segments` (App API). No name filter or pagination params in the spec, so filter client-side on `name` and `type=="manual"` (types are dynamic, manual, snapshot). Archived segments are excluded.
- Create: `POST /v1/segments` `{"segment":{"name":"CDP: VIP","description":"managed by CDP"}}` returns `{"segment":{"id":7,...}}`. Manual only.
- Add: `POST https://track.customer.io/api/v1/segments/{segment_id}/add_customers?id_type=email` with `{"ids":["a@example.com"]}`. Remove is the same shape at `/remove_customers`.
  - Max 1000 ids per request. `id_type` is one of `id`, `email`, `cio_id`, `phone` (default `id`). Phone must be E.164.
  - The endpoint "doesn't check that the people in `ids` exist ... and it doesn't create new profiles", so upsert the person first or the add is a silent no-op.
  - Neither page mentions subscription state. Subscription is held in the `unsubscribed` and `cio_subscription_preferences` attributes, which these calls do not touch.

**5. Events**

- v1: `POST /api/v1/customers/{identifier}/events`.

```json
{"name":"plan_upgraded","id":"01JF...ULID","timestamp":1764583200,"data":{"plan":"pro"}}
```

- `timestamp` is unix **seconds**. Only events within the past 72 hours can trigger automations.
- `id` is a ULID used for dedupe.
- `data.from_address`, `recipient` and `reply_to` are reserved and override message settings.
- Name max 100 bytes, data max 100,000 bytes (C3).
- Whether an event makes a person Customer.io lacks is not documented on any page read 2026-12-21 (journeys/events, integrations/api/send-data, the v1 and v2 track pages), and no update-only flag is documented. Only a CSV event upload says the people "_must_ already exist".
- v2 batch op: `{"type":"person","action":"event","identifiers":{"email":"..."},"name":"plan_upgraded","timestamp":1764583200,"id":"<ULID>","attributes":{...}}`.

**6. Deletion**

- `DELETE /api/v1/customers/{identifier}` (or v2 op `{"type":"person","action":"delete","identifiers":{...}}`). The 200 means "Customer.io queues the deletion ... without checking whether the person exists". **No status endpoint.**
- Privacy-grade erasure: `POST /api/v1/customers/{identifier}/suppress` (v2 `action:"suppress"`). It deletes the person and blocks their identifiers from being re-added. Any later identify from our CDP for that person is then dropped, which is what we want. Private key only (`pk_` gets 403).
- Caveat in the docs: other sources (JS snippet, later identify calls) can recreate a deleted person.

**7. Rate limits and errors**

- Track and Pipelines have no fixed limit. The guideline is about 3,000 requests per 3s, and Customer.io "doesn't reject or drop them because of volume" (C3).
- App API is limited to 10 req/s. A 429 carries `Retry-After` in seconds (C3). This covers segment list and create.
- Error shapes differ:
  - v1 Track 400 is `{"meta":{"errors":["..."]}}`.
  - v2 400 is `{"errors":[{"reason","field","message"}]}`.
  - v2 207 is `{"errors":[{"batch_index",...}]}` and the other ops are accepted.
- Which statuses are retryable on the Track API is not stated. Treat 5xx and network errors as retryable and 4xx as fatal.
- Writes are fire-and-forget. A 200 on identify can still produce an "Attribute Update Failure" visible only in the UI (C5 identify).

**8. PII format**

- Plaintext email. Email is case-insensitive as an identifier. Phone is E.164 for `id_type=phone`. Percent-encode identifiers in URL paths.

## Braze

Sources (read 2026-12-21):

- B1 https://www.braze.com/docs/api/basics
- B2 https://www.braze.com/docs/api/api_limits
- B3 https://www.braze.com/docs/api/errors
- B4 https://www.braze.com/docs/api/endpoints/user_data/post_user_track (and its spec `/docs/assets/api/openapi/users_track.yaml`)
- B5 https://www.braze.com/docs/api/endpoints/user_data/post_user_track_bulk (`users_track_bulk.yaml`)
- B6 https://www.braze.com/docs/api/endpoints/user_data/get_users_track_status (`users_track_status.yaml`)
- B7 https://www.braze.com/docs/api/endpoints/user_data/post_user_delete (`users_delete.yaml`)
- B8 https://www.braze.com/docs/api/objects_filters/user_attributes_object
- B9 https://www.braze.com/docs/user_guide/data/activation/custom_data/data_types
- B10 https://www.braze.com/docs/partners/isv_partners/cohort_import
- B11 https://www.braze.com/docs/partners/data_and_analytics/customer_data_platform/segment/segment_engage
- B12 https://www.braze.com/docs/user_guide/channels/email/subscriptions
- B13 https://www.braze.com/docs/user_guide/administer/personal/sdk_endpoints
- B14 https://www.braze.com/docs/api/objects_filters/event_object (read 2026-12-21: the event object takes `_update_existing_only`, "If this value is omitted, Braze will create a new user profile if the `external_id` does not already exist")

**1. Auth and instances**

- `Authorization: Bearer <REST API key>` and `Content-Type: application/json` (415 without it) (B3).
- Keys are per workspace with per-endpoint permissions (`users.track`, `users.delete`, `users.export.ids`, ...). Permissions can't be edited after creation, so a missing permission means minting a new key (B1).
- REST base is per cluster, so the user must supply it. From the `servers` block in B4:
  - US-01..08 `https://rest.iad-0N.braze.com`, US-10 `https://rest.us-10.braze.com`
  - EU-01 `https://rest.fra-01.braze.eu`, EU-02 `https://rest.fra-02.braze.eu`
  - AU-01 `https://rest.au-01.braze.com`, ID-01 `https://rest.id-01.braze.com`, JP-01 `https://rest.jp-01.braze.com`, KR-01 `https://rest.kr-01.braze.com`
  - B10's cluster table omits US-10.
- No API versioning header. Paths are unversioned, except a few like `/v2/subscription/status/set`.

**2. Credential check**

- There is no documented whoami endpoint for REST keys. The only validate endpoint is the partner cohort one (B10), which uses different credentials.
- Option A: `POST /users/export/ids` `{"external_ids":["cdp-probe"],"fields_to_export":["external_id"]}` returns 201 with `users: []` and the unknown id in `invalid_user_ids` (spec `users_export_ids.yaml`). It needs `users.export.ids` and is limited to 250/min for workspaces onboarded after 2024-08-22. `fields_to_export` is required for those workspaces.
- Option B: `POST /users/track` with `{}` should return 400 "Valid data must be provided..." for a good key. Whether auth is checked before body validation is **untested**.
- Bad key returns 401 `{"message":"Invalid API key: ..."}`. Missing permission returns 403 `{"message":"Access Denied"}`. Wrong cluster also gives 401 (B4, B3).

**3. Upsert attributes**

- `POST /users/track`. It is async, and 201 means queued.

```json
// keyed by external_id (email here is just an attribute)
{"attributes":[{"external_id":"u_123","email":"a@example.com","plan":"pro"}]}
// keyed by email (no primary identifier in the object)
{"attributes":[{"email":"a@example.com","plan":"pro"}]}
```

- Primary identifiers are `external_id` (case-sensitive, max 987 bytes), `user_alias` and `braze_id`. Only one is allowed per object.
- `email` and `phone` are lookup keys only when no primary is present, and email wins over phone. With a primary present they are just attributes (B4).
- Unknown email with no primary creates a new **email-only profile** (B4 FAQ).
- Duplicate trap: an `external_id` that doesn't exist plus an email that does creates a **new** profile. Use `/users/identify` to attach an external_id to an email-only profile, and `/users/merge` to fix duplicates.
- Multiple profiles per email are possible. Pass `email` as an object with `prioritization` to choose one.
- `_update_existing_only: true` updates only. Default is false except for aliases. `null` removes an attribute (B8).
- Batch per request (B2):
  - New MAU pricing: 75 objects total across attributes, events and purchases.
  - Legacy: 75 each, 225 total.
  - The plan is not discoverable via the API, so cap at 75 total.
- Each custom attribute write consumes a data point. Braze advises sending only deltas.
- `/users/track/bulk` allows 1,000 objects and 2MB but is "currently in limited beta ... not adding new customers" (B5). Don't build on it.
- Ordering of concurrent requests is not guaranteed. Send one request per user per batch window.
- Processing status: optional `group_id` on `/users/track`, then `GET /users/track/status?group_id=...`. This is **beta**, 1,500/min, 24h retention (B6).

**4. Audiences (idiomatic approach)**

- Braze has no list or static-segment write API for customers. Segments are dashboard filters, and the only segment endpoints are read-only exports.
- Cohort import (`/partners/{partner_name}/cohorts...`) needs a Braze-issued `partner_api_key` given to ISV partners plus a customer data import key (B10). A self-hosted CDP can't use it without becoming a Braze partner.
- Documented norm, per B11 (Segment Engage cloud mode): send each audience as a custom attribute, so the profile shows e.g. `dormant_shopper: true`. The user then builds a dashboard segment with filter `custom attribute equals true`.
- Recommendation is one boolean per audience. On exit set `false` (or `null` to remove), e.g. `{"external_id":"u_123","cdp_aud_vip":true}`.
- The alternative is an array attribute with `{"cdp_audiences":{"add":["vip"]}}` and `{"remove":["vip"]}` (no `$` for plain arrays, B8). The default max length is 500 items, and past that the **oldest item is silently dropped**. Max array size is 100KB (B9). Booleans avoid that and make filters simpler.
- Consent. Audience flags are plain custom attributes and do not touch `email_subscribe` or subscription groups (those are separate fields, B4).
  - **But** creating an email-only profile puts the user in the default "Subscribed" state, which default campaign targeting ("subscribed or opted in") will email (B12).
  - For audience-only writes, consider `_update_existing_only: true` so we never mint new profiles.

**5. Events**

- Same `/users/track` call, inside the `events` array, counting toward the 75-object cap.

```json
{"events":[{"external_id":"u_123","name":"plan_upgraded","time":"2026-12-01T10:00:00Z","properties":{"plan":"pro"}}]}
```

- `name` and `time` are required. `time` is ISO 8601.
- Property names can't start with `$`, and `time` and `event_name` are reserved.
- **No dedupe.** Every event object is a separate occurrence (B4 FAQ), so retries can double-count.

**6. Deletion**

- `POST /users/delete`. Up to 50 of one identifier type per request, as `external_ids`, `braze_ids`, `user_aliases`, `email_addresses` or `phone_numbers`.
- Email and phone entries need a `prioritization` array (`identified`, `unidentified`, `most_recently_updated`, max 2) and delete only one of several matching profiles.

```json
{"external_ids":["u_123"]}
{"email_addresses":[{"email":"a@example.com","prioritization":["unidentified","most_recently_updated"]}]}
```

- Returns 201 "queued for deletion". It is "typically under a second", but up to 5 minutes for caches. **No status endpoint.** Rate limit is 20,000/min, shared with identify, alias and merge (B7, B2).

**7. Rate limits and errors**

- Default limit is 250,000 req/hour per workspace for most endpoints (B1).
- `/users/track` limits are contract-specific. Data-points customers get a burst of 3,000 per 3 seconds (B4).
- On 429, wait `X-RateLimit-Retry-After` seconds (B4 FAQ).
  - The `X-RateLimit-*` headers are documented only for MAU-pricing contracts. Legacy contracts may not send them.
  - Doc conflict. B4 lists `X-RateLimit-Limit/Remaining/Reset` on non-429 responses, then says "the `RateLimit-Limit` ... headers are not returned" on 429, mixing the `X-` prefix. Read both spellings.
- Body is `{"message":"success","errors":[...]}`. 2xx with `errors` is a non-fatal per-object failure, and the rest is processed. Fatal is 4xx/5xx with `message` (B3).
- Retry 429 and 5xx (B3 says "Retry your request with exponential backoff" for 5XX). Don't retry 400 `Max Input Length Exceeded`, 401 or 403.

**8. PII format**

- Plaintext email. Phone is "recommended in E.164" and the delete endpoint requires E.164.
- Email case handling is not stated in the docs read.
- Field-level encryption, where hashed and KMS-encrypted email is sent instead, is a paid add-on (Braze user guide, field_level_encryption). Assume plaintext.
