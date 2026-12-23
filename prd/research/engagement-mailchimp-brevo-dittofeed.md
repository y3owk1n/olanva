# Engagement destinations: Mailchimp, Brevo, Dittofeed

All sources read on 2026-12-21. Mailchimp and Brevo pages were read as the vendors' own `.md` renderings (append `.md` to the docs URL). Dittofeed docs come from docs.dittofeed.com plus source at github.com/dittofeed/dittofeed commit `91277939a9afcee797ab2562025f6b02d823b00c` (main, 2026-10-12). "SRC path:line" below means that commit.

Lines marked **OBSERVED** come from live unauthenticated probes made today with a fake key, not from docs.

---

## 1. Mailchimp Marketing API

### Auth, base URL, version

- Header: `Authorization: Bearer <api_key>` or HTTP Basic with any username and the key as password. https://mailchimp.com/developer/marketing/api-concepts/authentication.md
- Version is the path segment `/3.0/`. There is no other version header. https://mailchimp.com/developer/marketing/api-concepts/api-structure.md
- **Docs vs reality on data center.** Every current docs page (structure, quickstart, every reference page) gives the root as `https://api.mailchimp.com/3.0/` with no `<dc>` prefix. The current docs never describe deriving a dc from the key. The only `{dc}` left is in the `web_id` admin URL. https://mailchimp.com/developer/marketing/api-concepts/api-structure.md , https://mailchimp.com/developer/marketing/api/lists/members/upsert-member.md
- **OBSERVED:** the bare host does not route by key. A fake `...-us1` key on `api.mailchimp.com` got `403 Forbidden "The API key provided is linked to a different datacenter."`. A fake `...-us22` key there got `401 API Key Invalid`, so the bare host appears to be us22. On `us1.api.mailchimp.com` the `-us1` key got the normal 401. **Use `https://${key.split('-').pop()}.api.mailchimp.com/3.0`.** This is the historical rule and it still works, but the current docs no longer state it. For OAuth tokens the current OAuth page doesn't say how to find the dc (https://mailchimp.com/developer/marketing/api-concepts/authentication/oauth-2.md).
- Keys carry full account access, can't be scoped, and don't expire. They're revoked if the creating user is removed. https://mailchimp.com/developer/marketing/api-concepts/authentication/api-keys.md

### Credential check

- `GET /3.0/ping` returns `{"health_status":"Everything's Chimpy!"}`. https://mailchimp.com/developer/marketing/api/ping/list.md , https://mailchimp.com/developer/marketing/build/start-developing/send-your-first-api-request.md
- A bad key gets 401 `{"type":...,"title":"API Key Invalid","status":401,"detail":...,"instance":...}`. A role that's too low gets 403. https://mailchimp.com/developer/marketing/api-concepts/errors.md
- **OBSERVED:** a wrong dc returns 403, not 401. Treat any 403 from ping as "bad config", not as transient.

### Upsert member with merge fields

- `PUT /3.0/lists/{list_id}/members/{subscriber_hash}`. `subscriber_hash` = MD5 of the lowercased email. This endpoint "also accepts a list member's email address or contact_id". Query `skip_merge_validation=true` lets required merge fields be omitted. https://mailchimp.com/developer/marketing/api/lists/members/upsert-member.md

```json
{ "email_address": "a@x.com", "status_if_new": "transactional", "merge_fields": { "FNAME": "Ada", "PLAN": "pro" } }
```

- `status_if_new` is required only when the email is new. `status` changes an existing member. Enum for both: `subscribed, unsubscribed, cleaned, pending, transactional`. Leave `status` out to avoid touching an existing member's subscription. (same page)
- **Add without marketing subscription:** use `transactional`. The import quickstart says "use `transactional` for a contact you're only tracking, not marketing to." https://mailchimp.com/developer/marketing/build/quickstarts/import-and-export-contacts.md . The reference pages list it only as an enum value with no definition. The beta Audiences endpoints model this as consent `unknown`, which maps to "Non-subscribed" ("open for transactional communication"). Those endpoints are "for evaluation or testing purposes only", so don't build on them. https://mailchimp.com/developer/marketing/api-concepts/audiences-endpoints-beta.md
- Merge fields must exist on the audience first. Create them with `POST /3.0/lists/{list_id}/merge-fields` `{name, type, tag?}`. Types: `text, number, address, phone, date, url, imageurl, radio, dropdown, birthday, zip`. Per-audience cap is `merge_field_limit` (plan-based, example 30). https://mailchimp.com/developer/marketing/api/lists/merge-fields/create-merge-field.md , https://mailchimp.com/developer/marketing/concepts/audiences/merge-fields.md
- **Batch:** `POST /3.0/lists/{list_id}`, "Up to 500 members ... with each API call". Body is `{members:[...], update_existing, sync_tags}` plus the query flags `skip_merge_validation` and `skip_duplicate_check`. The rendered reference shows item fields as `any`. The API self-description (https://api.mailchimp.com/schema/openapi/OpenAPI.json?expand) lists the item fields as `email_address, email_type, merge_fields, tags[], status, status_if_new, interests, language, location, ip_*, timestamp_*`. The response carries per-email `errors[]` with `error_code` `ERROR_CONTACT_EXISTS | ERROR_GENERIC`. https://mailchimp.com/developer/marketing/api/lists/batch-subscribe-or-unsubscribe.md . **Unclear:** `update_existing` is described only as "will change existing members' subscription status". The docs don't say whether `update_existing:false` also skips merge field updates for existing members. Test it, or use the per-member PUT through `/batches`.
- Long jobs: `POST /3.0/batches` `{operations:[{method,path,operation_id,body}]}` runs asynchronously, with a 16 MB body cap. https://mailchimp.com/developer/marketing/api-concepts/batch-operations.md

### Membership (tags = static segments)

- "Static segments are now known as tags." `GET /lists/{id}/segments?type=static` lists them, and the docs give `exclude_type=static` as the way "to exclude tags". https://mailchimp.com/developer/marketing/api/lists/segments/list-segments.md
- Per member: `POST /lists/{list_id}/members/{hash}/tags` `{"tags":[{"name":"vip","status":"active"}],"is_syncing":true}` returns 204. Use `inactive` to remove. A tag that doesn't exist yet is created. `is_syncing:true` stops tag automations from firing. This page documents only the MD5 hash in the path. https://mailchimp.com/developer/marketing/api/lists/members/create-member-tag.md
- Bulk: `POST /lists/{list_id}/segments/{segment_id}` `{"members_to_add":[emails],"members_to_remove":[emails]}`, max 500 per array. "Emails ... not present on the list will be ignored", so upsert members first. The response has `total_added/removed` and `errors[]`. https://mailchimp.com/developer/marketing/api/lists/segments/batch-add-or-remove-members.md
- Find or create: `GET /lists/{id}/tag-search?name=` does a **prefix** match, so filter for an exact name yourself. https://mailchimp.com/developer/marketing/api/lists/list-tag-search.md . Create with `POST /lists/{id}/segments` `{"name":"vip","static_segment":[]}` ("empty array will create a static segment"). https://mailchimp.com/developer/marketing/api/lists/segments/create-segment.md . Inferred: tag id = segment id, since tags are static segments. No page says so in those words.
- Neither tag nor segment calls touch `status`, so marketing subscription stays unchanged.

### Events

- `POST /lists/{list_id}/members/{hash}/events` returns 204. `name` must be 2-30 chars. `properties` is a map of string to **string** only. Optional `occurred_at` (ISO 8601) and `is_syncing`. No batch event endpoint exists (use `/batches`). https://mailchimp.com/developer/marketing/api/lists/members/create-member-event.md

```json
{ "name": "trial_started", "properties": { "plan": "pro" }, "occurred_at": "2026-12-21T10:00:00Z" }
```

- Not documented: what happens for an email that isn't a member (probably 404).

### Delete / erase

- Archive: `DELETE /lists/{id}/members/{hash}` returns 204. Re-adding should work (inferred, the page doesn't say). https://mailchimp.com/developer/marketing/api/lists/members/delete-member.md
- Permanent: `POST /lists/{id}/members/{hash}/actions/delete-permanent` returns 204. It removes PII and "will make it impossible to re-import the list member". https://mailchimp.com/developer/marketing/api/lists/members/create-member-action-delete-permanent.md . This is one-way. Use it only for erasure requests.
- Both are per audience ("same person in two audiences is two contacts"). https://mailchimp.com/developer/marketing/concepts/audiences/contacts.md

### Limits, errors, retry

- 10 simultaneous connections per **user** (not per key). Over that you get 429. "At exceptionally high volumes, you may receive an HTTP 429 or 403 without a JSON body." 120 s timeout. 16 MB body limit (413). Max 500 pending batch webhooks (429 on `/batches`). Abuse can disable access. https://mailchimp.com/developer/marketing/api-concepts/rate-limits-and-timeouts.md
- Errors are `application/problem+json` `{type,title,status,detail,instance}`. 400 "Invalid Resource" may include `errors[]`. https://mailchimp.com/developer/marketing/api-concepts/errors.md
- Retry: 429, 5xx, and 502 with an HTML body (CDN timeout). Also a bodiless 403 (throttle, per the rate-limit page). Do not retry 400/401/404/405/413/414/422/426, or a 403 with a JSON body (role, plan, wrong dc). None of the pages read documents an idempotency key. PUT upsert and tag POST are naturally idempotent, events are not. (errors page, rate-limits page)

---

## 2. Brevo API v3

### Auth, base URL, version

- `https://api.brevo.com/v3/`, header `api-key: <key>`. Send `content-type: application/json` too (406 otherwise). OAuth 2 client-credentials Bearer is the alternative. https://developers.brevo.com/docs/how-it-works.md , https://developers.brevo.com/docs/authentication-schemes.md
- The version is the `/v3` path. There's no version header.
- Account owners can enable "Block unknown IP addresses", which rejects valid keys from IPs that aren't whitelisted. Self-hosters must whitelist their server's egress IP. https://developers.brevo.com/docs/ip-security.md

### Credential check

- `GET /v3/account`. https://developers.brevo.com/reference/get-account.md . **Note:** it falls under "All other endpoints: 100 RPH" (general tier), so don't call it per sync run. https://developers.brevo.com/docs/api-limits.md
- **OBSERVED:** a bad key returns `401 {"message":"Key not found","code":"unauthorized"}`.

### Upsert contact attributes

- Single: `POST /v3/contacts` with `updateEnabled:true` is the upsert. https://developers.brevo.com/reference/create-contact.md

```json
{ "email": "a@x.com", "attributes": { "FIRSTNAME": "Ada", "PLAN": "pro" }, "updateEnabled": true }
```

Attribute names are UPPERCASE and "must be present in your Brevo account". Values with the wrong type are "ignored" silently. Leave out `emailBlacklisted` so subscription stays untouched. `listIds` adds to lists in the same call. The docs list only a 201 `{id}` response. The status for the update path isn't documented.

- Update only: `PUT /v3/contacts/{email-urlencoded}` (or `?identifierType=email_id`) returns 204 or 404. It takes `attributes, listIds, unlinkListIds, emailBlacklisted`. Warning: "If a blocklisted contact's email address is updated, it is going to remove that blocklisting". https://developers.brevo.com/reference/update-contact.md
- Batch update: `POST /v3/contacts/batch` `{"contacts":[{"email":..,"attributes":{..},"listIds":[..],"unlinkListIds":[..]}]}` returns 204. **No max size is documented.** The page doesn't say whether unknown emails get created (title is "Update multiple contacts"). The page exists at https://developers.brevo.com/reference/update-batch-contacts.md but is **missing from the reference index and from the contact-management OpenAPI file** (https://developers.brevo.com/openapi/contact-management.json). Treat it as possibly deprecated.
- Bulk create+update: `POST /v3/contacts/import` with `{jsonBody:[{email,attributes}], listIds:[..], updateExistingContacts:true, emptyContactsAttributes:false}` returns 202 `{processId}` and runs asynchronously, 10 MB max (8 MB advised). `listIds` is "Mandatory if newList is not defined", so an import always targets a list. Unknown attributes are ignored. `newList` needs a `folderId`. https://developers.brevo.com/reference/import-contacts.md
- Create attribute: `POST /v3/contacts/attributes/normal/{NAME}` `{"type":"text"}`. Types: `text, date, float, boolean, multiple-choice, ...`. Quota is 200 attributes. https://developers.brevo.com/reference/create-attribute.md , https://developers.brevo.com/docs/platform-quotas.md

### Membership (lists)

- Add: `POST /v3/contacts/lists/{listId}/contacts/add` with one of `{"emails":[..]}`, `{"ids":[..]}`, `{"extIds":[..]}`. Returns 201 `{contacts:{success:[..],failure:[..]}}`. It takes **existing** contacts only ("Add existing contacts"). https://developers.brevo.com/reference/add-contact-to-list.md
- Remove: `POST /v3/contacts/lists/{listId}/contacts/remove` with the same shapes, or `{"all":true}` (async, returns `processId`). https://developers.brevo.com/reference/remove-contact-from-list.md
- **Max per call is not stated** on the reference pages, in the OpenAPI, or in the sync guide (https://developers.brevo.com/docs/synchronise-contact-lists.md). Pick a conservative chunk size and confirm by test.
- Alternatives that skip the add/remove calls: `listIds`/`unlinkListIds` on update or batch update.
- List membership is separate from `emailBlacklisted`, so these calls don't change marketing opt-out.
- Find by name: `GET /v3/contacts/lists?limit=50&offset=` (max 50, no name filter), then match client-side. https://developers.brevo.com/reference/get-lists.md
- Create: `POST /v3/contacts/lists` `{"name":"vip","folderId":12}`. **`folderId` is required.** https://developers.brevo.com/reference/create-list.md . Get or create the folder with `GET /v3/contacts/folders` (max 50/page) or `POST /v3/contacts/folders` `{"name":".."}`. https://developers.brevo.com/reference/get-folders.md , https://developers.brevo.com/reference/create-folder.md . Quotas: 300 lists (Enterprise 600), 300 folders. https://developers.brevo.com/docs/platform-quotas.md

### Events

- `POST /v3/events` returns 204. https://developers.brevo.com/reference/create-event.md

```json
{ "event_name": "trial_started", "identifiers": { "email_id": "a@x.com" }, "event_date": "2026-12-21T10:00:00Z", "event_properties": { "plan": "pro" }, "contact_properties": { "PLAN": "pro" } }
```

`event_name` max 255 chars, `[A-Za-z0-9_-]` only. Properties max 50 KB. These are stored as custom events and don't trigger ecommerce automations.

- Batch: `POST /v3/events/batch`. The reference shows the body as `{"events":[...]}` (https://developers.brevo.com/reference/create-batch-events.md). **The guide disagrees.** Its prose and its cURL example send a bare top-level array `[ {...}, {...} ]`, while the OpenAPI requires an object with `events` (https://developers.brevo.com/openapi/events.json). The guide also gives **max 200 events and 512 KB body per request** (https://developers.brevo.com/docs/event-endpoints.md). Test both shapes before you pick one. Responses: 202 `{message,count}`, 207 partial `{errors:[{eventIndex:[..],message}]}`, 400 when all fail. Accepted events are not rolled back.
- Not documented: whether an event for an unknown email creates a contact (create-event.md, event-endpoints.md and openapi/events.json checked again 2026-12-21). `event_properties` takes string, integer, boolean, object and array in the schema, and the prose adds number and date. Keys are letters, digits, `-` and `_`, up to 255.

### Delete

- `DELETE /v3/contacts/{email-urlencoded}` (or `?identifierType=email_id`) returns 204. This is the full contact delete. The docs mention no separate GDPR or permanent variant. https://developers.brevo.com/reference/delete-contact.md

### Limits, errors, retry

- General tier: `/v3/contacts/*` 36,000 RPH and 10 RPS. `POST /v3/events` 36,000 RPH and 10 RPS. `POST /v3/events/batch` **30 RPM**. All other endpoints 100 RPH. Advanced (Pro/Enterprise) roughly doubles these. When two limits apply, both hold. https://developers.brevo.com/docs/api-limits.md
- Over the limit you get 429 with `x-sib-ratelimit-limit`, `-remaining`, and `-reset` (seconds). https://developers.brevo.com/docs/limit-headers.md
- Errors look like `{"code":"invalid_parameter","message":"..."}`. Codes include `missing_parameter, out_of_range, unauthorized, document_not_found, duplicate_parameter, duplicate_request, not_enough_credits, account_under_validation, permission_denied`. 402 means activation or credits. https://developers.brevo.com/docs/how-it-works.md
- Contact endpoints also list **425 Too Early** (enum includes `account_in_process`) with no explanation (create/update contact pages).
- Retry: 429 (wait `x-sib-ratelimit-reset`), 5xx, 425 (inferred). Don't retry 400/401/402/403/404/406.

---

## 3. Dittofeed (self-hosted)

### Auth, base URL, version

- Base URL: your API host. The lite container listens on port 3000 (the docs' port override example maps `3210:3000`). The standalone API service defaults to port 3001 (SRC packages/api/src/config.ts:49). SDKs take a `host` option, e.g. `https://PLACEHOLDER.onrender.com`. Routes are mounted under `/api/public/*` (write key) and `/api/admin/*` (admin key). https://docs.dittofeed.com/deployment/self-hosted/docker-compose.md , https://docs.dittofeed.com/deployment/self-hosted/render.md , SRC packages/api/src/buildApp/router.ts:97-144
- **Write key (public API).** Header `authorization: Basic base64(<secretId>:<secretValue>)`. Copy the full string from Settings > write key (the SDK example uses `writeKey: "Basic abcdefg..."`). SRC packages/isomorphic-lib/src/auth.ts:31 (`writeKeyToHeader`), https://docs.dittofeed.com/integrations/sdks/node.md . **Docs conflict:** the OpenAPI text says "format `Bearer <token>`" but its example is `Basic ...`. The server ignores the scheme word. It base64-decodes the second token and splits on `:` (SRC packages/backend-lib/src/auth.ts:75-115). Send `Basic`.
- **Admin key (admin API).** `Authorization: Bearer <adminApiKey>` (exactly two tokens, scheme must be `Bearer`). The workspace comes from a UUID `workspaceId` in the body or query, or the `df-workspace-id` header. Mismatched values return 400. SRC packages/api/src/buildApp/adminAuth.ts:258 , packages/api/src/workspace.ts:30-64 , packages/isomorphic-lib/src/constants/headers.ts:1 . Admin keys are 32 random bytes hex, created in the dashboard. SRC packages/backend-lib/src/adminApiKeys.ts:35
- Version to pin: the latest GitHub release is `v0.23.0` (2025-12-01). I re-checked the cited files at tag `v0.23.0` (manual-segment routes and `append`/`sync`, `/users/v2`, the admin Bearer check, `df-workspace-id`, the write-key split, the body limit and port defaults). They match main. Tags up to `v0.24.0-alpha.21` exist. The OpenAPI `info.version` is meaningless (`0.0.1`). https://github.com/dittofeed/dittofeed/releases

### Credential check

- Write key: no ping endpoint. `POST /api/public/apps/batch` with `{"batch":[]}`. The schema has no `minItems`, and the handler validates the key first, so it should return 204 or `401 {"message": ...}`. This is expected but untested (`submitBatchWithTriggers` wasn't read for the empty case). A missing header fails schema validation with 400, not 401. SRC packages/api/src/controllers/publicAppsController.ts:250-287 , https://docs.dittofeed.com/api-reference/endpoints/apps/batch.md (inferred from code, not documented as a check).
- Admin key: `GET /api/admin/segments/?workspaceId=<uuid>` returns 200, or 401 `{"message":"API key not valid"}` / `"Invalid authorization header"`. SRC adminAuth.ts:258-310

### Identify (traits)

- `POST /api/public/apps/identify` returns 204. https://docs.dittofeed.com/api-reference/endpoints/apps/identify.md

```json
{ "messageId": "uuid-v4", "userId": "cdp-person-123", "traits": { "email": "a@x.com", "plan": "pro" } }
```

**Required: `messageId` (idempotency key) plus `userId` or `anonymousId`. Email is not an identifier**, only a trait. Traits are arbitrary JSON. Optional `timestamp` (ISO 8601) and `context`.

- Batch: `POST /api/public/apps/batch` `{"batch":[{"type":"identify",...},{"type":"track",...}]}`. No item cap in the schema. The body is capped by Fastify `bodyLimit`, default **5 MiB** (env `apiBodyLimit`). SRC packages/api/src/config.ts:16,50 , packages/api/src/buildApp.ts:47

### Membership

Dittofeed membership is per `userId`.

- **Manual segment API (admin).** `POST /api/admin/segments/manual-segment/update` `{workspaceId, segmentId, userIds:[..], append?:bool, sync?:bool}` returns 200. `append` defaults to **false, which REPLACES the whole membership**. `sync:true` waits for the Temporal workflow. `POST /api/admin/segments/manual-segment/clear` `{workspaceId, segmentId}`. `GET /api/admin/segments/manual-segment/status`. https://docs.dittofeed.com/api-reference/auto/segments/post-apiadminsegmentsmanual-segmentupdate.md , .../post-apiadminsegmentsmanual-segmentclear.md , SRC packages/backend-lib/src/segments/manualSegments.ts:23-57
- **There's no per-user remove.** The only operations are `Append | Replace | Clear`. SRC packages/backend-lib/src/segments/manualSegmentWorkflow.ts:34-36 . To remove one person, send the full current member list with `append:false`.
- Create the segment with `PUT /api/admin/segments/` `{workspaceId, name, definition:{entryNode:{type:"Manual", version:<number>, id:"..."}, nodes:[]}}`. The docs don't explain what `version` means. https://docs.dittofeed.com/api-reference/auto/segments/put-apiadminsegments.md . Concept page: manual segments are "uploading a CSV of users", meant for one-off broadcasts. https://docs.dittofeed.com/resources/segment-nodes/manual.md
- **Trait-driven alternative** (supports adds and removes with only the write key): identify with a trait per audience, e.g. `traits.cdp_audience_vip: true|false`. Define the segment with a `Trait` node (`path`, operator `Equals|NotEquals|Exists|NotExists|GreaterThanOrEqual|LessThan|Within|HasBeen|AbsoluteTimestamp`). There's no array-contains operator, so use one trait per audience. The docs don't state the `path` syntax (dotted vs JSONPath). (put-apiadminsegments page above)

### Track

- `POST /api/public/apps/track` returns 204. Required: `messageId`, `event`, `userId` or `anonymousId`. `properties` is arbitrary JSON. Optional `timestamp` and `context`. https://docs.dittofeed.com/api-reference/endpoints/apps/track.md

```json
{ "messageId": "uuid-v4", "userId": "cdp-person-123", "event": "trial_started", "properties": { "plan": "pro" } }
```

### Delete

- `DELETE /api/admin/users/` with JSON body `{workspaceId, userIds:[..]}` returns 204. It deletes "events, and computed properties and segments" for those users. `DELETE /api/admin/users/v2?workspaceId=..&userIds=..` does the same with query params (for clients that drop DELETE bodies). https://docs.dittofeed.com/api-reference/auto/users/delete-apiadminusers.md , SRC packages/api/src/controllers/usersController.ts:98-133 . This needs the admin key, not the write key.

### Limits, errors, retry

- No rate limits found. The docs search and a GitHub code search for `rateLimit` / `@fastify/rate-limit` in the repo both returned nothing. The self-hoster's infra is the limit.
- Errors: 401 `{"message": string}` from the public and admin auth hooks. Schema validation failures come from Fastify's default 400 handler (inferred, since the shape isn't documented). The OpenAPI lists only 204/401 for public routes.
- Retry: 5xx, network errors, 429 if a proxy adds one. Because `messageId` is the documented idempotency key, retrying identify/track/batch is safe if you reuse the same `messageId`. Don't retry 400/401.
