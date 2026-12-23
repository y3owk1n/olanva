# SMS and WhatsApp channel modules: provider research

All sources read 2026-12-21. Every claim cites its source. "UNVERIFIED" marks claims I could not confirm in a primary source, with the reason. "INFERENCE" marks my own reading.

Source key (all read 2026-12-21):

- [TW-MSG] https://www.twilio.com/docs/messaging/api/message-resource (also fetched as `.md`)
- [TW-SEC] https://www.twilio.com/docs/usage/webhooks/webhooks-security
- [TW-NODE] https://raw.githubusercontent.com/twilio/twilio-node/main/src/webhooks/webhooks.ts (source code of the official SDK validator)
- [TW-TRACK] https://www.twilio.com/docs/messaging/guides/track-outbound-message-status (`.md`)
- [TW-STATUSCB] https://www.twilio.com/docs/messaging/guides/outbound-message-status-in-status-callbacks (`.md`)
- [TW-INBOUND] https://www.twilio.com/docs/messaging/guides/webhook-request
- [TW-TWIML] https://www.twilio.com/docs/messaging/twiml (`.md`, section "'STOP' and opt-out")
- [TW-AOO] https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out (`.md`)
- [TW-21610] https://www.twilio.com/docs/api/errors/21610
- [TW-OVR] https://www.twilio.com/docs/usage/webhooks/webhooks-connection-overrides (`.md`)
- [TW-FAQ] https://www.twilio.com/docs/usage/webhooks/webhooks-faq (`.md`)
- [TW-RESP] https://www.twilio.com/docs/usage/twilios-response (`.md`)
- [TW-LOG] https://www.twilio.com/docs/messaging/guides/outbound-message-logging (`.md`)
- [TW-ERR-n] https://www.twilio.com/docs/api/errors/{n} (headline only)
- [VG-MIG] https://developer.vonage.com/en/messages/guides/sms-migration-to-messages
- [VG-TECH] https://developer.vonage.com/en/messages/technical-details
- [VG-REF] https://developer.vonage.com/en/api/messages
- [VG-SIGN] https://developer.vonage.com/en/messages/concepts/signed-webhooks
- [VG-SIGN-SMS] https://developer.vonage.com/en/getting-started/concepts/signing-messages
- [VG-AUTH] https://developer.vonage.com/en/getting-started/concepts/authentication
- [VG-JWT-SRC] https://raw.githubusercontent.com/Vonage/vonage-node-sdk/3.x/packages/jwt/lib/verifySignature.ts
- [VG-STATUS] https://developer.vonage.com/en/messages/concepts/messages-status-callbacks
- [VG-ERR] https://developer.vonage.com/en/api-errors/messages
- [VG-OPTOUT] https://developer.vonage.com/en/opt-out-assist/guides/messaging-opted-out-numbers
- [VG-OOA] https://developer.vonage.com/en/opt-out-assist/overview
- [VG-OOA-EN] https://developer.vonage.com/en/opt-out-assist/guides/enabling-opt-out-assist
- [VG-WH] https://developer.vonage.com/en/getting-started/concepts/webhooks
- [META-CHANGELOG] https://developers.facebook.com/docs/graph-api/changelog
- [WA-SEND] https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages.md
- [WA-TPL] https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview.md
- [WA-TPL-COMP] https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components.md
- [WA-TPL-MKT-CUSTOM] https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/custom-marketing-templates.md
- [WA-TPL-MGMT] https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-management.md
- [WA-TPL-API] https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api.md
- [WA-WH-EP] https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint.md
- [WA-WH] https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview.md
- [GRAPH-WH] https://developers.facebook.com/docs/graph-api/webhooks/getting-started
- [WA-WH-STATUS] https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status.md
- [WA-WH-TEXT] https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text.md
- [WA-WH-BUTTON] https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/button.md
- [WA-WH-PREFS] https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/user_preferences.md
- [WA-OPTIN] https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in.md
- [WA-MKT] https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates.md
- [WA-PERUSER] https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/per-user-limits.md
- [WA-ERR] https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes.md
- [WA-BSUID] https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids.md

---

## 1. Twilio Programmable Messaging

### Send

- `POST https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Messages.json`, body `application/x-www-form-urlencoded`. [TW-MSG]
- Auth is HTTP Basic. The docs use API Key SID and secret (`-u $TWILIO_API_KEY:$TWILIO_API_SECRET`). Account SID plus Auth Token also works as Basic credentials. [TW-MSG]
- Required: `To` (E.164, or channel address like `whatsapp:+1555...`), a sender (`From` or `MessagingServiceSid`), and content (`Body`, `MediaUrl` or `ContentSid`). [TW-MSG]
- Optional: `StatusCallback` (URL), `ValidityPeriod` (1 to 36000 s, default 36000), `SendAt`/`ScheduleType` (Messaging Service only), `ShortenUrls`, etc. [TW-MSG]

```
POST /2010-04-01/Accounts/ACxxx/Messages.json
To=%2B15558675310&MessagingServiceSid=MGxxx&Body=Hi%20there&StatusCallback=https%3A%2F%2Fcdp.example%2Fhooks%2Ftwilio%2Fstatus%3Fsend_id%3Dabc
```

Response (abbreviated) [TW-MSG] [TW-LOG]:

```json
{ "sid": "SMaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "status": "queued", "direction": "outbound-api",
  "to": "+15558675310", "from": "+15557122661", "messaging_service_sid": "MGxxx",
  "num_segments": "1", "error_code": null, "error_message": null }
```

- `sid` matches `^(SM|MM)[0-9a-fA-F]{32}$`. [TW-MSG]
- Initial status is `queued` without a Messaging Service. With a Messaging Service it is `accepted` (or `scheduled` when `SendAt` is set). [TW-STATUSCB]
- No status callback is sent for the initial status. Read it from the create response. [TW-STATUSCB]
- Create returns 200 or 400 synchronously per [TW-LOG]. (INFERENCE: in practice create returns 201. Treat any 2xx as accepted.)

### Statuses

Values from [TW-MSG]:

- `queued`, `accepted`, `scheduled`, `sending`, `sent` (carrier accepted), `delivered`, `undelivered` (DLR says not delivered), `failed` (could not be sent at all)
- `read` (RCS and WhatsApp only, needs read receipts), `canceled` (scheduled message canceled)
- `receiving`, `received` (inbound only)
- `partially_delivered` is deprecated.

Which transitions fire a callback [TW-STATUSCB]:

- `queued` fires once a Messaging Service picks a sender. `canceled` also fires.
- After queuing: `sent` or `failed`, then `delivered` or `undelivered`, then possibly `read`.

### Status callback payload

The callback is a POST with form encoding. It carries a subset of the standard request params plus `MessageStatus` and `ErrorCode`. `ErrorCode` is set when the status is `failed` or `undelivered`. [TW-TRACK]

Verbatim example from [TW-TRACK]:

```
"AccountSid": "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
"From": "+15017250604"
"MessageSid": "SM1342fe1b2c904d1ab04f0fc7a58abca9"
"MessageStatus": "sent"
"SmsSid": "SM1342fe1b2c904d1ab04f0fc7a58abca9"
"SmsStatus": "sent"
```

- SMS/MMS adds `RawDlrDoneDate` (`YYMMDDhhmm`) on delivered or undelivered. [TW-TRACK]
- RCS and WhatsApp add `ChannelInstallSid`, `ChannelStatusMessage`, `ChannelPrefix` and `EventType`. `EventType=READ` means the message was read. [TW-TRACK]
- Callbacks can arrive out of order ("no guarantee that the status callback requests always arrive at your endpoint in the order they were sent"). Keep a monotonic status per SID. [TW-TRACK]
- Respond `200`. [TW-TRACK]
- To correlate, use `MessageSid` from the create response. (INFERENCE: you can also put your own id in the `StatusCallback` query string. That is safe because query params are part of the signed URL [TW-SEC].)

### X-Twilio-Signature validation (exact, from SDK source)

The docs describe it loosely and say "Don't implement your own signature validation" [TW-SEC]. We use plain fetch, so we port the reference implementation [TW-NODE]:

1. Choose the key and algorithm.
   - Default: key is the **account Auth Token**, algorithm HMAC-SHA1. This holds even if you send with API Keys. [TW-SEC] [TW-NODE]
   - If header `X-Twilio-Webhooks-Signature-Settings: key=<sharedKeyId>,algorithm=HMAC_SHA256|HMAC_SHA1` is present, use that shared key and algorithm. A missing header means the Auth Token with HMAC_SHA1. [TW-SEC] [TW-NODE `getSignatureAlgorithm`]
2. `data = fullUrl` exactly as Twilio requested it, query string included. Drop any `#fragment` because connection overrides are not signed. [TW-SEC] [TW-OVR]
3. For form POSTs, sort the param names (`Object.keys(params).sort()`) and append `name + value` for each, with no delimiters. If a value is an array, dedupe, sort and append `name+v` for each. [TW-NODE `toFormUrlEncodedParam`, `getExpectedTwilioSignature`]
4. `sig = base64(HMAC(key, utf8(data)))`. [TW-NODE `.digest("base64")`]
5. Compare in constant time with `X-Twilio-Signature`. [TW-NODE `safeCompare`]
6. The SDK tries the URL as received both with and without the default port (`:443`/`:80`). Then it tries a `new URL()`-normalised form and a legacy-querystring re-encoding. Port at least the with/without-port variants, because proxies change `Host`. [TW-NODE `validateRequest`]
7. JSON bodies: Twilio adds `?bodySHA256=<hex sha256 of raw body>` to the URL. Validate the signature with empty params, then check `hex(sha256(rawBody)) === bodySHA256`. [TW-SEC] [TW-NODE `validateRequestWithBody`, `getExpectedBodyHash`]

Behind a reverse proxy, rebuild the public URL Twilio used. "If you decode or re-encode the URL, signature validation fails." [TW-SEC]

### Inbound webhook

The inbound webhook is a POST with form encoding. [TW-FAQ]

- Params: `MessageSid`, `AccountSid`, `MessagingServiceSid`, `From`, `To`, `Body`, `NumMedia`, `NumSegments`, `MediaUrl{N}`, `MediaContentType{N}`, plus geo fields `FromCountry` etc. [TW-INBOUND]
- WhatsApp adds `ProfileName`, `WaId`, `ButtonPayload`, `ButtonText`. [TW-INBOUND]
- Respond with TwiML or an empty 200. [TW-FAQ]

```
MessageSid=SMxxx&AccountSid=ACxxx&MessagingServiceSid=MGxxx&From=%2B15551234567&To=%2B15557654321&Body=STOP&NumMedia=0&OptOutType=STOP
```

(Shape is assembled from the documented param names. `OptOutType` appears only with Advanced Opt-Out, see below.)

### Opt-out (STOP/START/HELP)

**Default behaviour (no Advanced Opt-Out)**

- "Twilio handles opt-outs on all long code phone numbers in accordance with industry standards. Opt out keywords are passed to your application to notify you that a user has opted out. All future messages to the user are not sent. 'Start' and 'Yes' keywords will also be passed to your application and to opt users back in." [TW-TWIML]
- Default English opt-out keywords: STOP, UNSUBSCRIBE, END, QUIT, STOPALL, REVOKE, OPTOUT, CANCEL. [TW-AOO]

**Advanced Opt-Out (Messaging Service feature)**

- Disabled by default. Once enabled it can only be disabled via support. It applies to every sender in the service pool. [TW-AOO]
- Keyword groups: opt-out, opt-in, help, each with a custom confirmation reply. Reserved and non-removable keywords are `stop`, `start`, `unstop` and `help`. Matching is case-insensitive. [TW-AOO]
- On an opt-out keyword, "it adds this phone number to a list of blocked numbers ... Any subsequent outgoing messages from your account to this user will fail with Error Code 21610 asynchronously." [TW-AOO]
- An opt-in keyword removes the block entry and sends the confirmation. HELP does not change the block list, and an opted-out user does not get the HELP reply. [TW-AOO]
- `OptOutType`:
  - "When an incoming message triggers one of your Opt-Out keywords, Twilio includes an `OptOutType` property in the request object sent to the webhook URL configured for your Messaging Service. The corresponding value is `START`, `STOP`, or `HELP`." [TW-AOO]
  - It is "not included in the webhook payload unless you have Advanced Opt-Out enabled". [TW-TWIML]
- When `OptOutType` is present, Twilio has already sent the confirmation. Do not reply again. [TW-AOO]
- US toll-free special case: STOP always unsubscribes at network level, so the custom message is not shown. Only START or UNSTOP undoes it ("YES" does not). [TW-AOO]

**Scope of the block (sources disagree, quoted as-is)**

- [TW-21610] says opted out of "your Twilio phone number".
- [TW-TWIML] says "When a user has opted out of a phone number that belongs to a Messaging Service, the user has also been opted out of receiving all messages sent from that particular Messaging Service."
- [TW-AOO] says "subsequent outgoing messages from your account to this user will fail".
- INFERENCE: model suppression per Messaging Service (or per sender when there is no service) in our own store, and treat 21610 as authoritative whatever the scope.

**Error 21610** "Attempt to send to unsubscribed recipient". Causes are that the handset replied "STOP", or the number was reassigned. The fix is to remove the number or ask the user to text "START". The page gives no HTTP status. [TW-21610]

- The tutorial says the failure arrives "asynchronously" [TW-AOO].
- INFERENCE: handle both a synchronous 4xx body `{"code":21610,...}` and a status callback with `ErrorCode=21610`. Either one should write a suppression record.

**UNVERIFIED**

- The Twilio help-center article "Twilio support for opt-out keywords" (help.twilio.com/articles/223134027) blocks automated fetches, so its exact keyword list is not confirmed.
- Whether HELP/INFO reach the webhook without Advanced Opt-Out comes only from a search-engine summary.

### Idempotency

- The Message create API has **no idempotency key**. The string "idempot" appears 0 times in [TW-MSG] `.md`. A retried POST after a network timeout can double-send.
- INFERENCE: retry create only when no response was received at all. Before retrying, look up recent messages with `GET /Messages.json?To=..&DateSent>=..`, or accept the risk.
- Inbound webhooks: "To distinguish retry attempts, use the HTTP header `I-Twilio-Idempotency-Token`." [TW-OVR] Dedupe on it, and on `MessageSid` plus `MessageStatus` for callbacks.

### Webhook retries

Retries are controlled by URL fragment overrides [TW-OVR]:

- `rc` retry count: 0 to 5, default 1.
- `rp` retry policy: `4xx`, `5xx`, `ct`, `rt`, `all`. **Default `ct`**, meaning only TCP connect or TLS failures are retried.
- `tt` total time: default 15000 ms.
- Example: `https://cdp.example/hooks/twilio/status#rc=3&rp=5xx,ct,rt`. The fragment is not part of the signature. [TW-OVR]
- A 5xx from our endpoint is NOT retried by default.

### Errors

- Error body: `{"status":400,"message":"No to number is specified","code":21201,"more_info":"http://www.twilio.com/docs/errors/21201"}`. [TW-RESP]
- HTTP `429` means you hit the API concurrency limit. `500` is a Twilio error. `503` is unavailable, try later. [TW-RESP]
- Error 20429 "Too many requests". [TW-ERR-20429]
- Retryable (INFERENCE from the descriptions above): HTTP 429/20429, 500, 503 and network errors, with backoff.
- Permanent: 21211 "Invalid 'To' Phone Number", 21408 "permissions disabled for the destination region", 21610 opted out, 21614 "'To' number is not a valid mobile number". [TW-ERR-n]
- Common async `ErrorCode` on undelivered or failed callbacks [TW-ERR-n headlines]:
  - 30003 Unreachable destination handset
  - 30004 Message blocked
  - 30005 Unknown destination handset
  - 30006 Landline or unreachable carrier
  - 30007 Message filtered
  - 30008 Unknown error
  - 30034 US A2P 10DLC unregistered number
  - 63016 WhatsApp outside messaging window
- Which async errors merit a resend is not documented. INFERENCE: never auto-resend 30004/30005/30006/30007/21610. 30003/30008 at most once, later.

---

## 2. Vonage

### Which API

- Use the **Messages API v1**. "The Vonage Messages API is the recommended way to send and receive SMS." It is "the recommended path for all new integrations". "Messages API currently supports two versions: v1 and the legacy v0." "We strongly recommend using Messages API v1 for your migration." [VG-MIG]
- The SMS API (`POST https://rest.nexmo.com/sms/json`, form-encoded, always HTTP 200 with status in the body) is labelled "SMS API (legacy)". [VG-MIG]
- Dashboard gotcha: the account's "Messaging API type" setting must be switched off "SMS API (legacy)". Otherwise inbound messages and DLRs keep using the SMS API config. [VG-MIG]

### Auth

[VG-TECH] [VG-MIG]:

- **Basic** auth is `apiKey:apiSecret` at account level, using account-level webhook URLs.
- **JWT** is the recommended choice for production. It is signed with the Vonage Application private key and uses the application's Inbound and Status URLs.
- JWT claims for Vonage-API auth [VG-AUTH]:
  - Algorithm RS256 ("RS256 is supported").
  - Required: `application_id`, `iat`, `jti`.
  - Optional: `nbf`, `exp`. Default expiry is 15 min, maximum 24 h.
- Rate limit: 75 req/s per API key. Exceeding it returns HTTP 429. Channel or carrier limits appear later as a `rejected` status webhook. [VG-TECH]

### Send

`POST https://api.nexmo.com/v1/messages`. Regional hosts are `api-eu`, `api-us`, `api-ap`. [VG-REF] [VG-TECH]

Example request (verbatim from [VG-MIG]):

```json
{ "message_type": "text", "text": "Hello from Vonage", "to": "447700900000", "from": "Vonage", "channel": "sms" }
```

Optional fields per [VG-REF] (names from the reference, values mine):

- `client_ref`: up to 100 chars, echoed in status webhooks.
- `webhook_url`: per-request status URL override.
- `webhook_version`: `v0.1` or `v1`.
- `ttl`: 20 to 604800 s.
- `sms.encoding_type`: `text`, `unicode` or `auto`.
- `to` is E.164 without `+` or `00` (max 50 chars). `text` is max 3200 chars.

Success is HTTP **202** with body `{ "message_uuid": "aaaaaaaa-bbbb-4ccc-8ddd-0123456789ab" }`. [VG-MIG]

Error body example, verbatim, HTTP 401 [VG-MIG]:

```json
{ "type": "https://developer.vonage.com/api-errors#unauthorized", "title": "Unauthorized",
  "detail": "You did not provide correct credentials.", "instance": "bf0ca0bf927b3b52e3cb03217e1a1ddf" }
```

Invalid params return HTTP 422. [VG-MIG]

### Status webhook

Statuses [VG-STATUS]:

- `submitted`: passed to the provider. This is the chargeable event for SMS.
- `delivered`
- `rejected`: invalid params, provider rejection, or TTL expiry. Comes with an `error` object.
- `undeliverable`: "unable to connect to the messaging provider".
- `read`: OTT channels only, not SMS.
- Typical final SMS states are `delivered` or `rejected`. [VG-STATUS]
- Timing: SMS final status can take up to 72 h. WhatsApp can take up to 30 days. [VG-STATUS]

Mapping from legacy DLR [VG-MIG]:

- accepted maps to submitted
- expired maps to rejected (error 1360)
- failed, unknown (1330) and rejected all map to rejected

Verbatim SMS example [VG-STATUS]:

```json
{ "message_uuid": "aaaaaaaa-bbbb-cccc-dddd-0123456789ab", "to": "447700900000", "from": "447700900001",
  "timestamp": "2023-05-01T14:00:00.000Z", "status": "submitted",
  "usage": { "currency": "EUR", "price": "0.0333" }, "client_ref": "string", "channel": "sms",
  "destination": { "network_code": "12345" }, "sms": { "total_count": "2" } }
```

**Field-name inconsistencies across Vonage pages. Parse tolerantly.**

- Segment count is `sms.total_count` [VG-STATUS] and `sms.count_total` [VG-OPTOUT].
- The failover block is `workflow.id`/`item_number` [VG-STATUS] and `workflow.workflow_id`/`items_number` [VG-REF via WebFetch summary, not verbatim].
- `error.title` is the string `"Unauthorized"` [VG-MIG] and also the number `1260` / `1240` [VG-STATUS] [VG-OPTOUT]. Get the error code from `error.type` (URL ending `#<code>`) or from a numeric `title`.

### Inbound webhook

Verbatim example from [VG-MIG]:

```json
{ "channel": "sms", "message_uuid": "aaaaaaaa-bbbb-4ccc-8ddd-0123456789ab", "to": "447700900000",
  "from": "447700900001", "timestamp": "2025-02-03T12:14:25Z", "text": "Hello From Vonage!",
  "sms": { "num_messages": "2", "keyword": "HELLO" },
  "usage": { "currency": "EUR", "price": "0.0333" }, "origin": { "network_code": "12345" } }
```

`sms.keyword` is the uppercased first word, so you can match STOP on it. [VG-REF]

### Webhook delivery and signing

**Delivery**

- Return any 2xx (200 to 205). "Anything other than a 2xx code will cause the Vonage servers to re-attempt callback delivery." [VG-WH] [VG-SIGN]
- The retry schedule is not documented on the pages read. UNVERIFIED.

**Signing**

- "Webhook signing is enabled by default for the Messages, Dispatch, Verify, and Voice APIs." [VG-SIGN] The same page also says "Signed Webhooks is off by default" in a Voice-capability paragraph. INFERENCE: that line is about Voice apps. Verify in the dashboard.
- Header: `Authorization: Bearer <JWT>`, `alg: HS256`, signed with the account **signature secret**, not the app private key. "SHA-256 is always used" regardless of the dashboard signature-method dropdown. [VG-SIGN]
- Claims: `iat`, `jti`, `iss: "Vonage"`, `payload_hash` ("A SHA-256 hash of the request payload"), `api_key` (use it to pick the signature secret), `application_id` (optional). [VG-SIGN]
- Verify:
  1. Check the HS256 signature with the secret.
  2. Optionally compare `sha256(body)` with `payload_hash` ("only need to verify the payload if you are using HTTP rather than HTTPS"). [VG-SIGN]
- UNVERIFIED (INFERENCE): the exact `payload_hash` encoding. The sample is 64 hex chars, so assume `hex(sha256(rawBody))`. Test against a live webhook.
- The official SDK verifier accepts `['RS256','HS256']` [VG-JWT-SRC]. Our port should pin **HS256 only** to avoid algorithm confusion.
- No replay check is documented. INFERENCE: reject tokens with stale `iat` and dedupe on `jti`.
- "In the rare case of an internal error, it is possible that the callback service will send an unsigned callback. By returning an HTTP 5xx response, a retry will be triggered." [VG-SIGN] So reply 5xx, not 401, on a missing signature.
- The legacy SMS API uses a different scheme: a `sig` param, MD5 hash or HMAC over `&k=v` sorted params with `&`/`=` replaced by `_`. Not needed if we use Messages v1. [VG-SIGN-SMS]

### Opt-out

- Sending to an opted-out number (Messages API): the send returns 202 and a `message_uuid`. The status webhook later has `status: "rejected"` and error **1240**. [VG-OPTOUT]

Verbatim example from [VG-OPTOUT]:

```json
{ "message_uuid": "aaaaaaaa-bbbb-cccc-dddd-0123456789ab", "to": "447700900000", "from": "447700900001",
  "status": "rejected",
  "error": { "type": "https://developer.vonage.com/api-errors/messages-olympus#1240", "title": 1240,
    "detail": "Illegal Number - You tried to send a message to a blocklisted phone number. That is, the user has already sent a STOP opt-out message and no longer wishes to receive messages from you.",
    "instance": "bf0ca0bf927b3b52e3cb03217e1a1ddf" },
  "usage": { "currency": "EUR", "price": "0.0000" }, "client_ref": "string", "channel": "sms",
  "destination": { "network_code": "12345" }, "sms": { "count_total": "1" } }
```

The block is per sending number ("opted out of receiving messages from the number you are sending from"). [VG-OPTOUT]

**Opt-Out Assist**

- It manages HELP/STOP keywords, replies and block lists for 10DLC and short code SMS/MMS. [VG-OOA]
- Enabling it takes a support or account-manager request. 10DLC is per brand `primary_account_id`. Short codes are per short code. [VG-OOA-EN]
- US toll-free STOP is handled at network level and cannot be disabled. [VG-OOA-EN]
- UNVERIFIED: whether inbound STOP still reaches our inbound webhook under Opt-Out Assist, and what happens outside the US/CA. The docs read do not say.
- INFERENCE: the module must itself match STOP/START/HELP on inbound (`sms.keyword`), keep its own suppression list, and treat error 1240 as a suppression signal.

### Errors

Codes from [VG-ERR]:

| Code | Meaning                             |
| ---- | ----------------------------------- |
| 1000 | Throttled, "Please wait and retry"  |
| 1010 | Missing params                      |
| 1020 | Invalid params                      |
| 1022 | Invalid template                    |
| 1170 | Invalid recipient                   |
| 1240 | Illegal Number (blocklisted, STOP)  |
| 1250 | Unroutable                          |
| 1260 | Destination unreachable             |
| 1270 | Subscriber age restriction          |
| 1280 | Number blocked by carrier           |
| 1300 | Not part of provider network        |
| 1310 | Not suitable device                 |
| 1320 | Message already sent                |
| 1330 | Delivery failed (unknown permanent) |
| 1340 | Outside allowed window              |
| 1360 | TTL expired                         |
| 1380 | Invalid resource                    |
| 1400 | Unsupported channel                 |
| 1420 | Invalid sender                      |
| 1430 | Invalid recipient for channel       |

- Retryable (INFERENCE): HTTP 429, 5xx and code 1000.
- Permanent: 1010/1020/1170/1240/1280/1300/1420/1430. 1330 says "retry if appropriate". [VG-ERR]
- No idempotency key is documented for `/v1/messages` on the pages read. UNVERIFIED as absent.
- Code 1320 "Message already sent" hints at server-side dedup, but its trigger is not documented.

---

## 3. WhatsApp Cloud API (Meta)

### Graph API version

- **v27.0**, released November 4, 2026, is current. v26.0 was released July 29, 2026. v25.0 expires July 29, 2028. [META-CHANGELOG]
- WhatsApp docs examples already use `v27.0`. [WA-SEND]
- If the version is omitted in the path, "defaults to the newest API version available to your app" [WA-TPL-MKT-CUSTOM]. Pin it explicitly.
- Docs moved from `developers.facebook.com/docs/whatsapp/...` to `developers.facebook.com/documentation/business-messaging/whatsapp/...`. Old URLs show a "This page has moved" stub. Append `.md` for raw markdown.

### Send a template

- `POST https://graph.facebook.com/v27.0/{PHONE_NUMBER_ID}/messages` with `Authorization: Bearer <token>` and JSON body. [WA-SEND]
- Templates are the only messages allowed outside the customer service window. [WA-TPL]

Named parameters, verbatim from [WA-TPL]:

```json
{ "messaging_product": "whatsapp", "recipient_type": "individual", "to": "+16505551234", "type": "template",
  "template": { "name": "order_confirmation", "language": { "code": "en_US" },
    "components": [ { "type": "body", "parameters": [
      { "type": "text", "parameter_name": "first_name", "text": "Jessica" },
      { "type": "text", "parameter_name": "order_number", "text": "SKBUP2-4CPIG9" } ] } ] } }
```

Positional parameters: same shape with no `parameter_name`. Values must be in `{{1}}`, `{{2}}` order. [WA-TPL]

Header media and URL button parameters, verbatim fragments [WA-TPL-MKT-CUSTOM] [WA-TPL-COMP]:

```json
{ "type": "header", "parameters": [ { "type": "image", "image": { "id": "<HEADER_ASSET_ID>" } } ] }
{ "type": "button", "sub_type": "url", "index": "0",
  "parameters": [ { "type": "text", "parameter_name": "customer_name", "text": "Gon%C3%A7alves" } ] }
```

URL button values must be percent-encoded by us. [WA-TPL-COMP]

**Parameter rules** [WA-TPL]

- Named: `{{first_name}}`, lowercase and underscores, in any order.
- Positional: `{{1}}` and up, in order.
- Positional is the default if `parameter_format` is unset.

**Response** [WA-SEND]

```json
{ "messaging_product": "whatsapp",
  "contacts": [ { "input": "+16505551234", "wa_id": "16505551234" } ],
  "messages": [ { "id": "wamid.HBgL...", "message_status": "accepted" } ] }
```

- `messages[0].id` (the `wamid`) is the id used in status webhooks.
- `message_status` appears only for templates under pacing.
- A 200 response means the request was accepted, not that the message was delivered. [WA-SEND]
- `to` should include `+` and the country code. Without `+`, the business number's country code is prepended. [WA-SEND]

**Correlation**: send `biz_opaque_callback_data` (string) and it is echoed in status webhooks. [WA-WH-STATUS]

**Ordering**: delivery order is not guaranteed. To enforce a sequence, wait for `delivered`. [WA-TPL]

### List templates on the WABA

- `GET https://graph.facebook.com/v27.0/{WABA_ID}/message_templates?fields=name,language,status,category,parameter_format,components&limit=100`, then follow `paging.next`. [WA-TPL-MGMT]
- Filter with `status=approved`. [WA-TPL-MGMT]
- `status` enum: `APPROVED`, `ARCHIVED`, `DELETED`, `DISABLED`, `IN_APPEAL`, `LIMIT_EXCEEDED`, `PAUSED`, `PENDING`, `PENDING_DELETION`, `REJECTED`. [WA-TPL-API WhatsAppBusinessHSMStatus]
- `category` enum: `AUTHENTICATION`, `MARKETING`, `UTILITY`, `FREE_SERVICE`. [WA-TPL-API WhatsAppBusinessHSMTag]
- Only `APPROVED` templates can be sent. [WA-TPL]
- Names are not unique. Name plus language identifies a template. [WA-TPL]
- Watch for `message_template_status_update` and `template_category_update` webhooks, because category can change after approval. [WA-TPL] [WA-WH]

Component format in list output, verbatim excerpt from [WA-TPL-MGMT]:

```json
{ "name": "coupon_expiration_reminder_number_vars", "parameter_format": "POSITIONAL", "language": "en",
  "status": "APPROVED", "category": "MARKETING", "sub_category": "CUSTOM", "id": "1304694804498707",
  "components": [
    { "type": "HEADER", "format": "TEXT", "text": "Act fast, {{1}}!", "example": { "header_text": ["Pablo"] } },
    { "type": "BODY", "text": "... coupon code, {{1}}, *expires in only {{2}} days!* ...",
      "example": { "body_text": [["SUMMER20", "10"]] } },
    { "type": "FOOTER", "text": "Lucky Shrub Succulents" },
    { "type": "BUTTONS", "buttons": [ { "type": "URL", "text": "See deals", "url": "https://www.luckyshrub.com/deals" },
                                      { "type": "QUICK_REPLY", "text": "Unsubscribe" } ] } ] }
```

- Named templates use `example.body_text_named_params: [{param_name, example}]`, or `header_text_named_params` for headers. [WA-TPL-MGMT] [WA-TPL-COMP]
- INFERENCE: derive the parameter list from these `example` blocks, or by parsing `{{...}}` in `text`.

### Webhooks

**Verification handshake** [WA-WH-EP]

- Meta sends `GET <url>?hub.mode=subscribe&hub.challenge=<c>&hub.verify_token=<t>`.
- If `hub.verify_token` equals our stored token, respond 200 with body `<c>`. Otherwise respond 4xx.

**Signature** [WA-WH-EP]

- Header `X-Hub-Signature-256: sha256=<hex>`. The value is HMAC-SHA256 of the JSON payload, keyed with the **app secret**.
- INFERENCE: compute it over the raw body bytes before JSON parsing. Compare in constant time.

**Delivery** [WA-WH-EP] [WA-WH]

- Respond 200. Anything else is retried "with decreasing frequency ... for up to 7 days".
- Retries go to all subscribed apps, so duplicates happen. Dedupe on `wamid` plus status.
- Batches hold up to 1000 updates. Payloads can be up to 3 MB.
- Webhooks can be delayed or arrive out of order. "Keep the status that is furthest along" `sent`, `delivered`, `read`, `played`. Never move a status backwards. [WA-WH]
- Conflict: the generic Graph webhook page says retries last 36 hours [GRAPH-WH]. The WhatsApp page says 7 days. Use the WhatsApp figure for WhatsApp.

**Status webhook**

Verbatim example from [WA-WH-STATUS], trimmed:

```json
{ "object": "whatsapp_business_account",
  "entry": [ { "id": "102290129340398", "changes": [ { "field": "messages", "value": {
    "messaging_product": "whatsapp",
    "metadata": { "display_phone_number": "15550783881", "phone_number_id": "106540352242922" },
    "contacts": [ { "profile": { "name": "Pablo M." }, "wa_id": "16505551234", "user_id": "US.13491208655302741918" } ],
    "statuses": [ { "id": "wamid.HBgL...", "status": "sent", "timestamp": "1750030073",
      "recipient_id": "16505551234", "recipient_user_id": "US.13491208655302741918",
      "pricing": { "billable": true, "pricing_model": "PMP", "type": "regular", "category": "marketing" } } ] } } ] } ] }
```

- `status` is one of `sent`, `delivered`, `read`, `failed`, `played` (voice). [WA-WH-STATUS]
- If delivered and read happen together, only `read` is sent. [WA-WH-STATUS]
- On `failed`: `contacts` is omitted and the status carries `errors[]` with `code`, `title`, `message`, `error_data.details` and `href`. [WA-WH-STATUS]
- `conversation` is omitted from v24.0+ except for free entry point windows. [WA-WH-STATUS]

**Inbound message**

Verbatim from [WA-WH-TEXT], trimmed:

```json
{ "field": "messages", "value": { "messaging_product": "whatsapp",
  "metadata": { "display_phone_number": "15550783881", "phone_number_id": "106540352242922" },
  "contacts": [ { "profile": { "name": "Sheena Nelson" }, "wa_id": "16505551234", "user_id": "US.13491208655302741918" } ],
  "messages": [ { "from": "16505551234", "from_user_id": "US.13491208655302741918", "id": "wamid.HBgL...",
    "timestamp": "1749416383", "type": "text", "text": { "body": "Does it come in another color?" } } ] } }
```

A quick-reply tap on a template arrives as `type: "button"` with `button: { "payload": "Unsubscribe", "text": "Unsubscribe" }` and `context.id` set to the original template's wamid. [WA-WH-BUTTON]

**Identity**: BSUIDs (business-scoped user IDs) and usernames

- Usernames roll out through 2026. Supporting BSUID "is required for all partners and directly-integrated businesses". [WA-BSUID]
- `wa_id`, `recipient_id` and `from` can be **omitted** when a user has a username and their phone number is unavailable. `user_id`, `recipient_user_id` and `from_user_id` (BSUID, e.g. `US.1349...`) are always present. [WA-WH-STATUS] [WA-WH-PREFS] [WA-BSUID]
- You can send to a BSUID via `recipient` instead of `to`. Authentication templates cannot be sent to a BSUID (error 131062). [WA-SEND]
- A BSUID is regenerated if the user changes phone number. [WA-BSUID]

### Opt-in and opt-out

**Opt-in (policy)** [WA-OPTIN]

- Businesses "are required to obtain opt-in permission, which can be general and not specifically for WhatsApp".
- The opt-in must name the business and state that the person is opting in. Any method is fine (SMS, web, IVR, paper) if it complies with law.
- The page advises letting people opt out per category and honouring it.
- WhatsApp has no carrier-style STOP keyword. INFERENCE: inbound "STOP" text or an "Unsubscribe" quick-reply is ours to interpret.

**Marketing opt-out (platform-enforced)** [WA-MKT]

- Users have an **"Offers and announcements"** setting with interested/not-interested feedback and **stop/resume** of marketing templates from a business.
- The literal phrase "Stop promotions" does not appear in the docs read.
- Sending a marketing template to a user who stopped: "the API will process the request but not send the message". A status webhook follows with `status: failed`, `code: 131050`, and title "Unable to deliver the message. This recipient has chosen to stop receiving marketing messages on WhatsApp from your business". [WA-MKT] [WA-ERR]
- The `user_preferences` webhook (subscribe to field `user_preferences`) fires only on stop or resume. [WA-WH-PREFS]

Verbatim from [WA-WH-PREFS]:

```json
{ "field": "user_preferences", "value": { "messaging_product": "whatsapp",
  "metadata": { "display_phone_number": "15550783881", "phone_number_id": "106540352242922" },
  "contacts": [ { "wa_id": "16505551234", "user_id": "US.13491208655302741918" } ],
  "user_preferences": [ { "wa_id": "16505551234", "user_id": "US.13491208655302741918",
    "detail": "User requested to resume marketing messages", "category": "marketing_messages",
    "value": "resume", "timestamp": 1731705721 } ] } }
```

`value` is `stop` or `resume`. This affects only the MARKETING category. Utility and authentication templates still deliver. (INFERENCE from `category: marketing_messages` and the 131050 wording.)

**Per-user marketing limits** [WA-PERUSER]

- WhatsApp caps marketing templates per user based on engagement.
- A failed status with **131049** means the cap was hit. Wait at least 24 h before resending. Repeated retries within 24 h can block delivery to that user for up to 24 h.
- Marketing messages sent inside an open customer service window do not count.
- **US numbers**: "WhatsApp does not currently deliver marketing template messages to WhatsApp users with United States phone numbers (+1 and a US area code)". The page names no specific error code for this.
- From March 2027, **131066** replaces 131049 when non-delivery is due to template quality or max price. 131049 remains for "healthy ecosystem". [WA-ERR]

**131063**: marketing templates are disabled on Cloud API when `disable_marketing_messages_on_cloud_api=true`, and the Marketing Messages API must be used instead. [WA-ERR]

### 24-hour customer service window

- A user message or call opens a 24 h window. Each new user message or call resets it. While it is open, free-form "service" messages are allowed. After it closes, only approved templates are allowed. [WA-SEND]
- Sending a non-template outside the window fails with **131047** "More than 24 hours have passed since the recipient last replied". [WA-ERR]
- Known issue: rarely you cannot reply even inside the window. [WA-SEND]

### Errors

Shape (verbatim) [WA-ERR]:

```json
{ "error": { "message": "(#130429) Rate limit hit", "type": "OAuthException", "code": 130429,
  "error_data": { "messaging_product": "whatsapp", "details": "Cloud API message throughput has been reached." },
  "error_subcode": 2494055, "fbtrace_id": "Az8or2yhqkZfEZ-_4Qn_Bam" } }
```

- Branch on `error.code` and `error_data.details`, never on HTTP status or title. [WA-ERR]
- Errors arrive synchronously, asynchronously via the `statuses[].errors` webhook, or both. [WA-ERR]
- The template API reference shows an `is_transient` boolean on some Graph errors, e.g. `code: 2` with `"is_transient": true`. [WA-TPL-API]

Meta publishes no "retryable" list. The grouping below is mine, quoting the per-code guidance in [WA-ERR]:

**Retry with backoff** ("try again" / "try later" / temporary)

| Code   | Meaning                                                |
| ------ | ------------------------------------------------------ |
| 1      | Possible server error                                  |
| 2      | "Temporary due to downtime or due to being overloaded" |
| 4      | App rate limit                                         |
| 80007  | WABA rate limit                                        |
| 130429 | Throughput                                             |
| 131000 | "Unknown error. Try again."                            |
| 131016 | "Service temporarily unavailable"                      |
| 131056 | Same recipient too fast, "Wait and retry"              |
| 133004 | Server temporarily unavailable                         |
| 131057 | Maintenance mode                                       |

**Retry no sooner than 24 h**: 131049.

**Do not retry**

| Code              | Meaning                                              |
| ----------------- | ---------------------------------------------------- |
| 131050            | Marketing stopped, "Do not retry"                    |
| 130403            | Business blocked user, "Do not retry"                |
| 131026            | Not a WhatsApp user, or similar                      |
| 131047            | Outside the window, so send a template instead       |
| 131048            | Spam rate limit or quality                           |
| 131064            | Template classification enforcement                  |
| 132000            | Param count mismatch                                 |
| 132001            | Template missing, or wrong language, or not approved |
| 132012            | Param format                                         |
| 132015/132016     | Template paused                                      |
| 132007            | Policy                                               |
| 131051            | Unsupported type                                     |
| 131008/131009/100 | Bad params                                           |
| 368/131031        | Account restricted                                   |
| 130497            | Country restriction                                  |

**Auth (alert the operator, do not retry)**: 0, 3, 10, 190, 200, 131005.

**Idempotency**: no idempotency key appears in the Messages API reference ("idempot" 0 hits in `reference/whatsapp-business-phone-number/message-api.md`). A retried POST after a timeout can double-send. INFERENCE: only retry on errors that prove the message was not accepted.

---

## Unverified or conflicting, in one place

- Twilio opt-out scope: number, Messaging Service or account. Sources conflict (see section 1).
- Twilio 21610 sync vs async: the docs say async, and the error page gives no HTTP status.
- Twilio help-center keyword article: not readable by automated fetch.
- Twilio HELP forwarding without Advanced Opt-Out: seen only in a search summary.
- Vonage `payload_hash` encoding: hex is inferred from the sample.
- Vonage webhook retry schedule: not documented on the pages read.
- Vonage Opt-Out Assist: whether inbound STOP is forwarded is not documented.
- Vonage field names differ across pages (`total_count`/`count_total`, `workflow.*`, `error.title` type).
- Vonage [VG-REF] example JSON: the WebFetch tool reported that the page's example blocks were empty when rendered. Only the field names and constraints from [VG-REF] are used here. The JSON examples above come from [VG-MIG], [VG-STATUS] and [VG-OPTOUT], fetched with curl.
- WhatsApp: no error code is named for marketing templates sent to US numbers.
- WhatsApp: the "Stop promotions" button wording does not appear in the current docs.
- Meta webhook retry window: 7 days on the WhatsApp page, 36 h on the generic Graph page.
