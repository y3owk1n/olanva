# Email channel modules: SES v2, Resend, Postmark, SMTP

All sources read 2026-12-21. Primary sources only (vendor docs, API reference, OpenAPI spec, RFC, npm registry, package source). Items marked **UNVERIFIED** could not be confirmed from a primary source.

## Cross-provider summary

|                      | SES v2                                                                                                                 | Resend                                                   | Postmark                                                 |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------- |
| Send                 | `POST https://email.{region}.amazonaws.com/v2/email/outbound-emails`                                                   | `POST https://api.resend.com/emails`                     | `POST https://api.postmarkapp.com/email`                 |
| Auth                 | SigV4, service `ses`, region e.g. `us-east-1`                                                                          | `Authorization: Bearer re_...` (+ `User-Agent` required) | `X-Postmark-Server-Token`                                |
| Custom headers       | `Content.Simple.Headers: [{Name, Value}]`                                                                              | `headers: {name: value}`                                 | `Headers: [{Name, Value}]`                               |
| Idempotency          | none                                                                                                                   | `Idempotency-Key` header, 24h                            | none                                                     |
| Returned id          | `MessageId`                                                                                                            | `id`                                                     | `MessageID`                                              |
| Webhook id field     | `mail.messageId`                                                                                                       | `data.email_id`                                          | `MessageID`                                              |
| Webhook auth         | SNS RSA signature (cert fetched from SigningCertURL)                                                                   | Svix HMAC-SHA256                                         | Basic auth in URL, custom headers, IP allowlist. No HMAC |
| Hard bounce          | `bounce.bounceType == "Permanent"`                                                                                     | `data.bounce.type == "Permanent"`                        | `RecordType "Bounce"`, `Type "HardBounce"` (TypeCode 1)  |
| Complaint            | `eventType "Complaint"`                                                                                                | `type "email.complained"`                                | `RecordType "SpamComplaint"`                             |
| Provider suppression | account-level list (bounce+complaint), accepted then Bounce or Complaint event with subtype `OnAccountSuppressionList` | team-wide list, `email.suppressed` event                 | per message stream, send rejected with ErrorCode 406     |

---

## 1. Amazon SES (API v2)

### 1.1 Send

- Endpoint: `POST /v2/email/outbound-emails`, JSON body. Source: https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html
- Host: `email.{region}.amazonaws.com` (also dual-stack `email.{region}.api.aws` and FIPS variants). Source: https://docs.aws.amazon.com/general/latest/gr/ses.html and botocore endpoint ruleset https://raw.githubusercontent.com/boto/botocore/develop/botocore/data/sesv2/2019-09-27/endpoint-rule-set-1.json (`https://email.{Region}.{PartitionResult#dnsSuffix}`).
- **SigV4 signing**: service name `ses` (not `sesv2`, not `email`). Region is the plain region code, e.g. `us-east-1`. Credential scope is `YYYYMMDD/us-east-1/ses/aws4_request`. Source: botocore model metadata `"endpointPrefix":"email"`, `"signingName":"ses"`, `"signatureVersion":"v4"`, `"protocol":"rest-json"` in https://raw.githubusercontent.com/boto/botocore/develop/botocore/data/sesv2/2019-09-27/service-2.json. With the JS SDK use `@aws-sdk/client-sesv2` `SendEmailCommand`.
- Minimal body with one-click headers (Simple content). Field names from the API reference above:

```json
{
  "FromEmailAddress": "News <news@mail.example.com>",
  "Destination": { "ToAddresses": ["user@example.org"] },
  "ConfigurationSetName": "cdp-events",
  "EmailTags": [{ "Name": "send_id", "Value": "s_123" }],
  "Content": {
    "Simple": {
      "Subject": { "Data": "Hello", "Charset": "UTF-8" },
      "Body": {
        "Text": { "Data": "Hi there", "Charset": "UTF-8" },
        "Html": { "Data": "<p>Hi there</p>", "Charset": "UTF-8" }
      },
      "Headers": [
        { "Name": "List-Unsubscribe", "Value": "<https://cdp.example.com/u/opaque-token>" },
        { "Name": "List-Unsubscribe-Post", "Value": "List-Unsubscribe=One-Click" }
      ]
    }
  }
}
```

- Header constraints: name is printable ASCII except `:`, max 126 chars. Value printable ASCII, max 995 chars, name+value max 996. Source: https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_MessageHeader.html
- Disallowed as custom headers with Simple/Templated content: `BCC, CC, Content-Disposition, Content-Type, Date, From, Message-ID, MIME-Version, Reply-To, Return-Path, Subject, To`. SES overrides `Message-ID` and `Date`. `List-Unsubscribe` and `List-Unsubscribe-Post` may appear only once. Source: https://docs.aws.amazon.com/ses/latest/dg/send-email-concepts-email-format.html
- If you use SES `ListManagementOptions` (SES-hosted contact lists), SES **overrides** your `List-Unsubscribe`/`List-Unsubscribe-Post` headers, and only adds them when the email has a single recipient. Without `ListManagementOptions` your own headers are used as-is. Subscription management only works with Easy DKIM. Source: https://docs.aws.amazon.com/ses/latest/dg/sending-email-subscription-management.html. For a CDP that owns opt-outs, do not send `ListManagementOptions`.
- `EmailTags` are echoed back on every event in `mail.tags` (only with configuration-set event publishing, not identity feedback notifications). Source: https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-examples.html. Good place for our own send id.
- **Idempotency: none.** The SendEmail request syntax has no client token field (API reference above). Dedupe on our side (store send row before calling, and treat a timeout as "unknown" not "failed").
- Limits. Source: https://docs.aws.amazon.com/ses/latest/dg/quotas.html
  - Sandbox: 200 recipients per 24h, 1 per second, verified recipients only. Production quotas are per account per region and set by AWS.
  - Max 50 recipients per message (To+CC+BCC). Max message size 40 MB for v2 API/SMTP.
  - Quotas count recipients, not messages.
  - All API actions **other than SendEmail/SendBulkEmail** are throttled at 1 request per second (matters for suppression-list sync calls).

### 1.2 Returned id

Response `200 {"MessageId": "..."}`. Every event carries the same value in `mail.messageId`. SES may accept a message and then not send it (e.g. virus, bad template data). Sources: API_SendEmail page, https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html

### 1.3 Events (configuration set, SNS, HTTPS)

Setup:

1. Create a configuration set and an event destination with `SnsDestination: { TopicArn }` and `MatchingEventTypes` from `SEND | REJECT | BOUNCE | COMPLAINT | DELIVERY | OPEN | CLICK | RENDERING_FAILURE | DELIVERY_DELAY | SUBSCRIPTION`. Source: https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_EventDestinationDefinition.html
2. Topic must be **Standard** (FIFO not supported). Topic policy must allow `ses.amazonaws.com` to `sns:Publish`, conditioned on `AWS:SourceAccount` and `AWS:SourceArn` = the configuration set ARN. Source: https://docs.aws.amazon.com/ses/latest/dg/event-publishing-add-event-destination-sns.html
3. Subscribe our HTTPS URL to the topic. SNS POSTs a `SubscriptionConfirmation`. We must GET the `SubscribeURL` (or call `ConfirmSubscription` with `Token`). No notifications flow until confirmed. Source: https://docs.aws.amazon.com/sns/latest/dg/SendMessageToHttp.prepare.html
4. Send with `ConfigurationSetName` (or make it the identity default).

SNS HTTP delivery facts (same SendMessageToHttp.prepare page):

- Headers `x-amz-sns-message-type` (`SubscriptionConfirmation | Notification | UnsubscribeConfirmation`), `x-amz-sns-message-id`, `x-amz-sns-topic-arn`, `x-amz-sns-subscription-arn`.
- `Content-Type: text/plain; charset=UTF-8` even though the body is JSON. Read raw text and `JSON.parse`. (Can be changed via delivery policy `headerContentType`, see retries page below.)
- Endpoint must answer within about 15 s with a 2xx. Default retry for HTTP/S is 3 retries, 20 s apart. Use `x-amz-sns-message-id` to dedupe retries.
- Only 5xx and 429 are retried. Any other non-2xx is a permanent failure and the message is dropped (unless a DLQ is attached). Source: https://docs.aws.amazon.com/sns/latest/dg/sns-message-delivery-retries.html. A custom HTTP/S delivery policy allows up to 100 retries, total 3600 s max.
- HTTPS endpoint needs a cert from a CA trusted by SNS.

SNS envelope (Notification). The SES event is a **JSON string inside `Message`** (parse twice):

```json
{
  "Type": "Notification",
  "MessageId": "22b80b92-fdea-4c2c-8f9d-bdfb0c7bf324",
  "TopicArn": "arn:aws:sns:us-east-1:123456789012:ses-events",
  "Message": "{\"eventType\":\"Bounce\",\"bounce\":{...},\"mail\":{...}}",
  "Timestamp": "2026-12-21T00:54:06.655Z",
  "SignatureVersion": "2",
  "Signature": "EXAMPLEw6JRN...",
  "SigningCertURL": "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-....pem",
  "UnsubscribeURL": "https://sns.us-east-1.amazonaws.com/?Action=Unsubscribe&SubscriptionArn=..."
}
```

**SNS signature verification** (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message-verify-message-signature.html and https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html):

- String to sign is `Key\nValue\n` pairs in this fixed byte-sorted order, ending with a single trailing `\n`:
  - Notification: `Message`, `MessageId`, `Subject` (only if present), `Timestamp`, `TopicArn`, `Type`.
  - SubscriptionConfirmation / UnsubscribeConfirmation: `Message`, `MessageId`, `SubscribeURL`, `Timestamp`, `Token`, `TopicArn`, `Type`.
- Values are the JSON-decoded strings (escapes like `\n` restored).
- `SignatureVersion` `1` = RSA-SHA1, `2` = RSA-SHA256. `Signature` is base64.
- Fetch the cert only over HTTPS and only from an AWS SNS host (docs example `https://sns.us-east-1.amazonaws.com`). Reject unexpected `TopicArn`. Cache certs by URL.
- In Node: `crypto.createVerify('RSA-SHA256').update(str).verify(certPem, sig, 'base64')` with the PEM cert works directly (node:crypto accepts an X.509 PEM as a public key).
- Verify `SubscriptionConfirmation` too before visiting `SubscribeURL`, and check its host is `sns.{region}.amazonaws.com`.
- Leave SNS "raw message delivery" off, since the signed envelope is what we verify. (Inference, not stated in docs.)

Event JSON (inside `Message`). Field lists: https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html. Examples: https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-examples.html

- `eventType`: `Bounce | Complaint | Delivery | Send | Reject | Open | Click | Rendering Failure | DeliveryDelay | Subscription`. (Identity-level feedback notifications use `notificationType` instead and carry no tags. Use event publishing.)
- Common `mail` object: `messageId`, `destination[]`, `timestamp`, `source`, `tags{}`, `headers[]`, `commonHeaders`.

```json
{ "eventType": "Delivery",
  "mail": { "messageId": "EXAMPLE7c19...-000000", "destination": ["recipient@example.com"],
            "tags": { "ses:configuration-set": ["ConfigSet"], "send_id": ["s_123"] } },
  "delivery": { "timestamp": "2016-10-19T23:21:04.133Z", "recipients": ["recipient@example.com"],
                "smtpResponse": "250 2.6.0 Message received", "processingTimeMillis": 11893 } }

{ "eventType": "Bounce",
  "bounce": { "bounceType": "Permanent", "bounceSubType": "General",
              "bouncedRecipients": [{ "emailAddress": "recipient@example.com", "action": "failed",
                                      "status": "5.1.1", "diagnosticCode": "smtp; 550 5.1.1 user unknown" }],
              "timestamp": "2017-08-05T00:41:02.669Z", "feedbackId": "0100..." },
  "mail": { "messageId": "EXAMPLE7c19...-000000", "destination": ["recipient@example.com"] } }

{ "eventType": "Complaint",
  "complaint": { "complainedRecipients": [{ "emailAddress": "recipient@example.com" }],
                 "complaintFeedbackType": "abuse", "complaintSubType": null,
                 "timestamp": "2017-08-05T00:41:02.669Z", "feedbackId": "0100..." },
  "mail": { "messageId": "EXAMPLE7c19...-000000" } }

{ "eventType": "Open",
  "open": { "ipAddress": "192.0.2.1", "timestamp": "2017-08-09T22:00:19.652Z",
            "userAgent": "Mozilla/5.0 ...", "isBotEvent": "Unlikely" },
  "mail": { "messageId": "EXAMPLE7c19...-000000", "destination": ["recipient@example.com"] } }

{ "eventType": "Click",
  "click": { "ipAddress": "192.0.2.1", "link": "https://...", "linkTags": { "k": ["v"] },
             "timestamp": "2017-08-09T23:51:25.570Z", "userAgent": "...", "isBotEvent": "Likely" },
  "mail": { "messageId": "EXAMPLE7c19...-000000" } }
```

- Open/Click have no per-recipient field. Recipient comes from `mail.destination`. Send one recipient per message so this is unambiguous.
- `isBotEvent` (`Likely`/`Unlikely`) on Open and Click is useful for filtering machine opens.
- Delivery and Bounce can list multiple recipients (`delivery.recipients[]`, `bounce.bouncedRecipients[]`).

### 1.4 Hard vs soft bounce, complaint

Source: contents page above, "Bounce types".

- **Hard**: `bounceType == "Permanent"`. Subtypes `General`, `NoEmail`, `Suppressed` (global list), `OnAccountSuppressionList`, `EmailValidationSuppressed`, `OnTenantSuppressionList`. The last three were never attempted and do not count toward bounce rate.
- **Soft**: `bounceType == "Transient"` (`General`, `AutoReply`, `MailboxFull`, `MessageTooLarge`, `CustomTimeoutExceeded`, `ContentRejected`, `AttachmentRejected`). SES only publishes Transient after it has stopped retrying. `AutoReply` means it actually reached the mailbox.
- `Undetermined`/`Undetermined`: treat as soft.
- `DeliveryDelay` events are interim soft failures (SES still retrying).
- **Complaint**: `eventType == "Complaint"`. `complaintFeedbackType` comes from the ISP ARF report (`abuse`, `fraud`, `not-spam`, ...) and may be absent. `complainedRecipients` may list every recipient on the complaining domain, since ISPs redact. `complaintSubType == "OnAccountSuppressionList"` means it was not sent at all.

### 1.5 Provider suppression

Source: https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list.html

- Accounts created after 2019-11-25 have the account-level list on by default for BOUNCE and COMPLAINT. Per region.
- Sending to a suppressed address: **SES accepts the call (200 + MessageId) but does not send**. We then get a Bounce event with `bounceSubType: OnAccountSuppressionList`, or a Complaint event with `complaintSubType: OnAccountSuppressionList` (contents page above). Neither is a fresh bounce or complaint, so do not count them as new signals. It still counts toward daily quota.
- Only hard bounces are added. Entries stay until removed (or 90 days after an account pause).
- **Gmail does not send complaint data to SES**, so Gmail "Report spam" never reaches us. One-click unsubscribe is the only signal there.
- Suppression list API calls are case-sensitive on the address.
- Configuration sets can override account-level suppression (use, disable, or own reasons).

### 1.6 Errors

- AWS REST-JSON errors. SendEmail-specific: `AccountSuspendedException` 400, `BadRequestException` 400, `LimitExceededException` 400, `MailFromDomainNotVerifiedException` 400, `MessageRejected` 400, `NotFoundException` 404, `SendingPausedException` 400, `TooManyRequestsException` 429. Source: API_SendEmail page.
- Common: `ThrottlingException` **400** (retryable despite 400), `InternalFailure` 500, `ServiceUnavailable` 503, `RequestTimeoutException` 408, `ExpiredTokenException` 403, `IncompleteSignature` 403, `RequestEntityTooLargeException` 413. Source: https://docs.aws.amazon.com/ses/latest/APIReference-V2/CommonErrors.html
- Wire format: SES v2 is `rest-json` (botocore metadata). Per the Smithy `aws.restJson1` spec, clients must accept the error type from the `X-Amzn-Errortype` header, a `__type` body field, or a `code` body field. Normalise by taking the part before the first `:` and after the first `#`. Source: https://smithy.io/2.0/aws/protocols/aws-restjson1-protocol.html (operation error serialization). Message is in the JSON body (`message`/`Message`, parse both).
- Retry: 429 `TooManyRequestsException`, 400 `ThrottlingException`, 408, 500, 503. Do not retry other 4xx. Remember a retry can double-send since there is no idempotency key.
- Daily quota and max send rate share one error, `ThrottlingException`, told apart only by message text `Daily message quota exceeded` vs `Maximum sending rate exceeded`. SES drops the message. AWS says wait up to 10 minutes and retry. Back off briefly on the rate case and pause the channel on the daily case. SMTP equivalents are `454 Throttling failure: ...`. Source: https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas-errors.html

---

## 2. Resend

### 2.1 Send

- `POST https://api.resend.com/emails`, `Authorization: Bearer re_xxx`, `Content-Type: application/json`. Source: https://resend.com/docs/api-reference/emails/send-email and https://resend.com/docs/api-reference/introduction
- **A `User-Agent` header is mandatory.** Requests without it get 403 (error code 1010). Source: introduction page. Set it explicitly on `fetch`.
- Body: `from`, `to` (string or array, max 50), `subject`, `html`, `text` (auto-generated from html if omitted, `""` to opt out), `cc`, `bcc`, `reply_to`, `headers` (object), `tags` ([{name, value}], ASCII letters/digits/`_`/`-`, max 256 chars), `scheduled_at`, `attachments` (40 MB total after base64), `template`, topic id. Source: send-email page and OpenAPI https://raw.githubusercontent.com/resend/resend-openapi/main/resend.yaml (`SendEmailRequest`).

```http
POST /emails HTTP/1.1
Host: api.resend.com
Authorization: Bearer re_xxx
Content-Type: application/json
User-Agent: cdp/1.0
Idempotency-Key: send/s_123

{
  "from": "News <news@mail.example.com>",
  "to": ["user@example.org"],
  "subject": "Hello",
  "html": "<p>Hi there</p>",
  "text": "Hi there",
  "headers": {
    "List-Unsubscribe": "<https://cdp.example.com/u/opaque-token>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
  },
  "tags": [{ "name": "send_id", "value": "s_123" }]
}
```

- Response: `200 {"id": "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794"}`.
- Custom `List-Unsubscribe` via `headers` is documented as a supported use. Source: https://resend.com/docs/dashboard/emails/custom-headers
- **Idempotency**: `Idempotency-Key` header, 1 to 256 chars, kept 24 h. Same key + same body returns the original response without resending. Same key + different body returns `409 invalid_idempotent_request`. Concurrent duplicate returns `409 concurrent_idempotent_requests` (retry later). Bad length returns `400 invalid_idempotency_key`. Supported on send and batch send. SMTP equivalent header `Resend-Idempotency-Key`. Source: https://resend.com/docs/dashboard/emails/idempotency-keys
- **Rate limit**: 10 requests/s per team, shared across all keys. Headers `ratelimit-limit`, `ratelimit-remaining`, `ratelimit-reset`, `retry-after`. Over limit returns 429. Source: https://resend.com/docs/api-reference/rate-limit
- Open and click tracking are **domain settings** (`open_tracking`, `click_tracking` on the domain). Source: OpenAPI domain schemas. The send schema has no tracking field, so we infer there is no per-message override.

### 2.2 Id in webhooks

Send `id` == webhook `data.email_id`. Webhooks also include `data.message_id` (RFC Message-ID header, absent on `email.scheduled`, `email.failed`, `email.suppressed`) and `data.tags` as an object. Source: https://resend.com/docs/webhooks/emails/clicked (field descriptions).

### 2.3 Webhooks

- Configure in dashboard or `POST /webhooks {"endpoint": "...", "events": ["email.delivered", ...]}`. Response includes `signing_secret`. Source: OpenAPI `CreateWebhookRequest`.
- Event types: `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.opened`, `email.clicked`, `email.failed`, `email.suppressed`, `email.scheduled`, `email.received`. Also `suppression.added` / `suppression.removed`. Sources: https://resend.com/docs/dashboard/webhooks/event-types, https://resend.com/docs/dashboard/emails/email-suppressions
- **Signature (Svix)**. Headers `svix-id`, `svix-timestamp`, `svix-signature`. Must verify against the **raw body**. Source: https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests. Scheme from Svix's own docs https://docs.svix.com/receiving/verifying-payloads/how-manual:
  - signed content = `${svix_id}.${svix_timestamp}.${rawBody}`
  - key = base64-decode(secret without `whsec_` prefix)
  - expected = base64(HMAC-SHA256(key, signed content))
  - `svix-signature` is a space-separated list of `v1,<base64>`. Accept if any matches, constant-time compare.
  - Check timestamp is within a tolerance. Docs give no number. **UNVERIFIED**: Svix libraries use 5 minutes.
  - About 15 lines with `node:crypto`. No dependency needed.
- Retries: immediately, then 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h. Endpoint auto-disabled after sustained failure. Manual replay available. Source: https://resend.com/docs/dashboard/webhooks/retries-and-replays. Which status codes count as success is not stated (**UNVERIFIED**, return 2xx). Dedupe on `svix-id`.

Payload examples (verbatim shape from https://resend.com/docs/webhooks/emails/bounced, `.../clicked`, `.../complained`, `.../suppressed`):

```json
{ "type": "email.bounced", "created_at": "2026-11-22T23:41:12.126Z",
  "data": { "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
            "message_id": "<111-222-333@email.example.com>",
            "from": "Acme <onboarding@resend.dev>", "to": ["delivered@resend.dev"],
            "subject": "Sending this example",
            "bounce": { "type": "Permanent", "subType": "Suppressed",
                        "message": "The recipient's email address is on the suppression list ..." },
            "tags": { "category": "confirm_email" } } }

{ "type": "email.clicked", "created_at": "...",
  "data": { "email_id": "...", "to": ["delivered@resend.dev"],
            "click": { "ipAddress": "122.115.53.11", "link": "https://resend.com",
                       "timestamp": "2026-11-24T05:00:57.163Z", "userAgent": "Mozilla/5.0 ..." } } }

{ "type": "email.complained", "created_at": "...",
  "data": { "email_id": "...", "to": ["delivered@resend.dev"], "tags": { } } }

{ "type": "email.suppressed", "created_at": "...",
  "data": { "email_id": "...", "to": ["delivered@resend.dev"],
            "suppressed": { "type": "OnAccountSuppressionList",
                            "message": "Resend has suppressed sending to this address ..." } } }
```

`email.delivered` and `email.opened` (https://resend.com/docs/webhooks/emails/delivered, `.../opened`) carry only the common envelope, no event sub-object in the documented example:

```json
{ "type": "email.opened", "created_at": "2026-02-22T23:41:12.126Z",
  "data": { "broadcast_id": "...", "created_at": "2026-02-22T23:41:11.894Z",
            "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
            "message_id": "<111-222-333@email.example.com>",
            "from": "Acme <onboarding@resend.dev>", "to": ["delivered@resend.dev"],
            "subject": "Sending this example", "template_id": "...",
            "tags": { "category": "confirm_email" } } }
```

So opens carry no IP/user agent/timestamp beyond `created_at`, and no bot flag.

### 2.4 Hard vs soft, complaint

Source: https://resend.com/docs/dashboard/emails/email-bounces

- `bounce.type`: `Permanent` (hard: `General`, `NoEmail`), `Transient` (soft: `General`, `MailboxFull`, `MessageTooLarge`, `ContentRejected`, `AttachmentRejected`), `Undetermined`.
- Conflict: the `email.bounced` page lists `Permanent, Temporary` as examples and `MessageRejected` as a subtype, and the event-types page says `email.bounced` fires on permanent rejection. Treat anything other than `Permanent` as soft. Soft failures may arrive as `email.delivery_delayed` instead.
- These names mirror SES (Resend's example payloads carry SES-style text). Inference only.
- Complaint: `email.complained`. No feedback type field. Gmail/Workspace may not send complaints (suppressions page).

### 2.5 Suppression

Source: https://resend.com/docs/dashboard/emails/email-suppressions

- Team-wide across all domains. Added on hard bounce, complaint, or manually. No expiry.
- Sends to suppressed addresses are skipped and logged as `suppressed`, and fire `email.suppressed`. What the send API returns in that case is not documented (**UNVERIFIED**, likely 200 with an id).
- Removal via dashboard or API (up to 100 at a time). Re-suppressed on next bounce or complaint.
- Topic opt-out: if `topic_id` (OpenAPI `SendEmailRequest.topic_id`) is set and the contact opted out, the email "isn't sent and will be marked as failed". Source: send-email page.

### 2.6 Errors

- Body shape `{"name": "validation_error", "statusCode": 422, "message": "..."}`. Source: OpenAPI examples (the errors page does not show the body).
- Retry: `429 rate_limit_exceeded` (honour `retry-after`), `409 concurrent_idempotent_requests`, `409 resource_locked`, `500 application_error`, `503 service_unavailable`, `503 dns_lookup_failed`.
- Do not retry: `429 daily_quota_exceeded` (resets midnight UTC) and `429 monthly_quota_exceeded` (both 429 but not transient, switch on `name`), `400/422` validation, `401`, `403` (unverified domain, test-mode restriction, missing User-Agent).
- Source: https://resend.com/docs/api-reference/errors

---

## 3. Postmark

### 3.1 Send

- `POST https://api.postmarkapp.com/email`, headers `X-Postmark-Server-Token: <server token>`, `Accept: application/json`, `Content-Type: application/json`. Source: https://postmarkapp.com/developer/api/email-api
- Body: `From` (confirmed sender signature or domain), `To` (comma-separated string), `Cc`, `Bcc` (max 50 recipients total), `Subject`, `HtmlBody`/`TextBody`, `ReplyTo`, `Headers` [{Name, Value}], `Tag`, `Metadata` {}, `TrackOpens` bool, `TrackLinks` (`None | HtmlAndText | HtmlOnly | TextOnly`), `MessageStream` (default `outbound`), `Attachments`. Max request 10 MB (batch 50 MB, 500 messages). Sources: email-api page, https://postmarkapp.com/developer/api/overview

Example below uses `MessageStream: "outbound"` (transactional, handling `None`), where our headers pass through. On a broadcast stream they only take effect with `Custom` handling (see next bullet).

```json
{
  "From": "news@mail.example.com",
  "To": "user@example.org",
  "Subject": "Hello",
  "HtmlBody": "<p>Hi there</p>",
  "TextBody": "Hi there",
  "MessageStream": "outbound",
  "TrackOpens": true,
  "TrackLinks": "HtmlAndText",
  "Metadata": { "send_id": "s_123" },
  "Headers": [
    { "Name": "List-Unsubscribe", "Value": "<https://cdp.example.com/u/opaque-token>" },
    { "Name": "List-Unsubscribe-Post", "Value": "List-Unsubscribe=One-Click" }
  ]
}
```

- Response: `{"To": "...", "SubmittedAt": "...", "MessageID": "uuid", "ErrorCode": 0, "Message": "OK"}`.
- **Unsubscribe headers and streams (important)**. Source: https://postmarkapp.com/support/article/1299-how-to-include-a-list-unsubscribe-header and https://postmarkapp.com/developer/api/message-streams-api
  - Broadcast streams require unsubscribe management. Default `UnsubscribeHandlingType: Postmark` adds RFC 8058 headers itself and "there is not a way to edit the List-Unsubscribe headers when Postmark is managing your unsubscribes".
  - `Custom` handling (our own headers on a broadcast stream) **requires Postmark support approval**.
  - Transactional streams (`None`) pass our custom unsubscribe headers through.
  - So: for marketing via Postmark, either get `Custom` approved, or accept Postmark-managed unsubscribes and ingest them via the SubscriptionChange webhook.
- **Idempotency: none.** "At this time, Postmark does not currently support an idempotency key feature." Source: https://postmarkapp.com/support/article/what-is-an-idempotency-key
- **Rate limit**: 429 exists but no numeric limit is documented. **UNVERIFIED**.

### 3.2 Id in webhooks

Send `MessageID` == webhook `MessageID` on all outbound webhook types. `Metadata` and `Tag` from the send are echoed on every webhook. Sources: webhook pages below.

### 3.3 Webhooks

- Configured per server via UI or `POST /webhooks` (server token) with `Url`, `MessageStream` (default `outbound`), `HttpAuth {Username, Password}`, `HttpHeaders [{Name, Value}]`, `Triggers {Open{Enabled, PostFirstOpenOnly}, Click, Delivery, Bounce{Enabled, IncludeContent}, SpamComplaint{Enabled, IncludeContent}, SubscriptionChange}`. On create Postmark test-POSTs each enabled type and fails with 422 / ErrorCode 1364 if our endpoint does not return 200. Source: https://postmarkapp.com/developer/api/webhooks-api
- **Security**: "Postmark does not currently support HMAC webhook signature verification." Options are basic auth credentials in the URL over HTTPS, a secret in `HttpHeaders`, and an IP allowlist (https://postmarkapp.com/support/article/800-ips-for-firewalls#webhooks). Source: https://postmarkapp.com/developer/webhooks/webhooks-overview. Plan: per-webhook random secret in a custom header, constant-time compare.
- Retries: 1, 5, 10, 10, 10, 15 min. Retried on 5xx, 408, 429, network failure. **Any other 4xx (400, 401, 403, 404, 422...) drops the event, no retry.** So never return 4xx for transient problems. `X-PM-Retries-Remaining` header. `X-PM-Webhook-Trace-Id` is stable across retries (dedupe key). Source: webhooks-overview.
- Open webhook sends only first open unless `PostFirstOpenOnly: false`.

Payloads (verbatim from https://postmarkapp.com/developer/webhooks/delivery-webhook, `bounce-webhook`, `spam-complaint-webhook`, `open-tracking-webhook`, `click-webhook`, `subscription-change-webhook`, trimmed):

```json
{ "RecordType": "Delivery", "MessageStream": "outbound", "ServerID": 23,
  "MessageID": "883953f4-6105-42a2-a16a-77a8eac79483", "Recipient": "margareth@nasa.com",
  "Tag": "welcome-email", "DeliveredAt": "2026-11-05T16:33:54.9070259Z",
  "Details": "250 2.0.0 OK ...", "Metadata": { "PropA": "some value" } }

{ "RecordType": "Bounce", "MessageStream": "outbound", "ID": 692560173,
  "Type": "HardBounce", "TypeCode": 1, "Name": "Hard bounce",
  "MessageID": "883953f4-...", "Email": "margareth@nasa.com",
  "BouncedAt": "2026-11-05T16:33:54.9070259Z", "Inactive": true, "CanActivate": true,
  "Description": "...", "Details": "...", "Metadata": { } }

{ "RecordType": "SpamComplaint", "Type": "SpamComplaint", "TypeCode": 100001,
  "MessageID": "883953f4-...", "Email": "margareth@nasa.com",
  "Inactive": true, "CanActivate": false, "BouncedAt": "..." }

{ "RecordType": "Open", "FirstOpen": true, "MessageID": "883953f4-...",
  "Recipient": "margareth@nasa.com", "ReceivedAt": "...", "UserAgent": "...",
  "Platform": "WebMail", "ReadSeconds": 5, "Geo": { "IP": "203.0.113.42" } }

{ "RecordType": "Click", "ClickLocation": "HTML", "OriginalLink": "https://example.com/confirm-your-address",
  "MessageID": "883953f4-...", "Recipient": "margareth@nasa.com", "ReceivedAt": "..." }

{ "RecordType": "SubscriptionChange", "MessageID": "883953f4-...", "MessageStream": "outbound",
  "ChangedAt": "...", "Recipient": "margareth@nasa.com", "Origin": "Recipient",
  "SuppressSending": true, "SuppressionReason": "HardBounce", "Metadata": { } }
```

Note the recipient field name differs: `Email` on Bounce/SpamComplaint, `Recipient` on the rest.

### 3.4 Hard vs soft, complaint

Source: https://postmarkapp.com/developer/api/bounce-api (bounce types table)

- Documented: `HardBounce` (1) is hard, `SoftBounce` (4096) and `Transient` (2) are soft. The per-event `Inactive` flag says whether Postmark deactivated the address. Use `Inactive` as the hard-bounce switch.
- Our grouping (inference from the type descriptions, not a Postmark classification): treat `BadEmailAddress` (100000) and `ManuallyDeactivated` (100002) as hard. Treat `DnsError` (256), `AutoResponder` (64), `Unknown` (2048), `ChallengeVerification` (16384), `Blocked` (100006), `DMARCPolicy` (100009) as soft unless `Inactive` is true.
- Complaint: separate `RecordType: "SpamComplaint"` webhook (Type `SpamComplaint`, 100001). `SpamNotification` (512) is a spam-filter bounce, not a user complaint.
- `Unsubscribe` (16) bounce type exists for mailed unsubscribe replies.

### 3.5 Suppression ("inactive recipients")

Sources: https://postmarkapp.com/developer/api/suppressions-api, subscription-change-webhook page, https://postmarkapp.com/developer/api/overview

- Per **message stream**. Reasons `HardBounce`, `SpamComplaint`, `ManualSuppression` (also used for Postmark-managed unsubscribes).
- Sending to an inactive address is **rejected at the API**: HTTP 422, `ErrorCode 406` (inactive recipient). Since no MessageID is issued, we infer no webhook follows. Record the outcome from the API response.
- HardBounce suppressions can be deleted (reactivates). SpamComplaint suppressions cannot.
- Endpoints: `GET /message-streams/{stream}/suppressions/dump`, `POST .../suppressions` and `POST .../suppressions/delete` (50 per call).
- `SubscriptionChange` webhook tells us about every add/remove (`SuppressSending` true/false), which is how to mirror Postmark-managed unsubscribes into the CDP.

### 3.6 Errors

Source: https://postmarkapp.com/developer/api/overview

- Body `{"ErrorCode": 300, "Message": "..."}`. Code also in `X-PM-ApiErrorCode` header.
- HTTP: 401 bad token, 413 too large, 415 missing headers, 422 validation (check `ErrorCode`), 429 rate limited, 500 server error, 503 planned outage.
- Useful ErrorCodes (all HTTP 422): 300 invalid send request, 406 inactive recipient, 410 batch over 500, 413 "This account is not approved to send email" (not the same as HTTP 413), 1480 IP not allowed.
- Retry: 429, 500, 503, network errors. Not 422.

---

## 4. One-click unsubscribe requirements

RFC 8058, https://www.rfc-editor.org/rfc/rfc8058.html:

- Sec 3.1: `List-Unsubscribe` MUST contain one HTTPS URI (may also have a mailto). `List-Unsubscribe-Post` MUST contain the single key/value `List-Unsubscribe=One-Click`.
- Sec 3.1: The URI MUST carry enough info to identify the recipient and list. It SHOULD include an opaque or hard-to-forge component, and the server SHOULD verify it. The POST MUST NOT include cookies, HTTP auth, or other context. Sender MUST NOT answer with an HTTPS redirect.
- Sec 3.2: Receiver POSTs the `List-Unsubscribe-Post` value as body. SHOULD be `multipart/form-data`, MAY be `application/x-www-form-urlencoded`. **Our handler must accept both** and must not require a CSRF token or session.
- Sec 3.1 and 4: Message MUST have a valid DKIM signature, and both headers MUST be in the `h=` tag. Without it the receiver SHOULD NOT offer one-click.
- Example (sec 8.1):

```
List-Unsubscribe: <https://example.com/unsubscribe/opaquepart>
List-Unsubscribe-Post: List-Unsubscribe=One-Click

POST /unsubscribe/opaquepart HTTP/1.1
Host: example.com
Content-Type: application/x-www-form-urlencoded
Content-Length: 26

List-Unsubscribe=One-Click
```

Google, https://support.google.com/a/answer/81126 and FAQ https://support.google.com/a/answer/14229414:

- Senders of 5,000+ messages/day to Gmail (since 2024-02-01): marketing and subscribed messages must support one-click unsubscribe with both headers per RFC 8058, plus a visible unsubscribe link in the body (link need not be one-click).
- SPF and DKIM, and DMARC (`p=none` is fine). TLS. Spam rate under 0.10%, never 0.30%.
- FAQ: fulfil unsubscribes within 48 hours. "Transactional messages are excluded from this requirement." mailto links "don't meet our one-click unsubscribe requirement". Include one HTTPS URL.

Yahoo, https://senders.yahooinc.com/best-practices/:

- SPF and DKIM, DMARC at least `p=none` and DMARC must pass.
- Functioning list-unsubscribe header supporting one-click for marketing and subscribed messages. RFC 8058 POST "highly recommended". Honour unsubscribes within 2 days. Spam rate below 0.3%.

DKIM coverage per provider:

- **UNVERIFIED for SES, Resend and Postmark.** None of their docs list which headers their managed DKIM signs. SES says its own subscription management works with Easy DKIM, which implies its signer covers these headers when SES adds them, but nothing says the same for custom headers.
- Check once per provider by sending to a test mailbox and reading the `h=` tag of the `DKIM-Signature` header. Both `list-unsubscribe` and `list-unsubscribe-post` must appear.
- Nodemailer's DKIM signer covers both by default (see 5).

Checklist for our unsubscribe endpoint:

- HTTPS, POST, accepts urlencoded and multipart, body `List-Unsubscribe=One-Click`.
- Token in path identifies recipient + list. Sign the token (HMAC) so it cannot be forged.
- 200 with no redirect. Idempotent. No auth or cookies required.
- Also serve GET with a confirm page (some clients open the URL, and link scanners prefetch GET, so GET must not unsubscribe by itself).

---

## 5. Plain SMTP

nodemailer from the npm registry, https://registry.npmjs.org/nodemailer/latest, and the published tarball:

- Latest **10.6.8**, published 2026-12-19. License field **`MIT-0`**. The LICENSE file in the tarball has MIT wording without the attribution condition, consistent with MIT-0.
- **Zero runtime dependencies.** `engines: node >=20`. `"type": "module"` with ESM and CJS exports. Ships its own types (`types: ./dist/cjs/nodemailer.d.ts`), so `@types/nodemailer` is not needed. (`@types/nodemailer` latest is 8.0.2 per https://registry.npmjs.org/@types/nodemailer/latest, two majors behind.) Unpacked 1.9 MB, 165 files.
- Built-in DKIM signer. Default signed headers include `List-Unsubscribe` and `List-Unsubscribe-Post`, with a source comment citing RFC 8058 (`dist/esm/dkim/sign.js` lines 27-34 in 10.6.8).
- nodemailer.com doc pages for DKIM and list headers returned 404 today, so behaviour above is from source, not docs.

Recommendation: **a dependency is warranted for SMTP.**

- Hand-rolling SMTP means STARTTLS/implicit TLS, AUTH (PLAIN/LOGIN/XOAUTH2), pipelining, dot-stuffing, MIME multipart/alternative, RFC 2047 header encoding, line folding, quoted-printable, and DKIM relaxed canonicalisation. That is a lot of surface to get wrong.
- nodemailer is MIT-0 and dependency-free, so supply-chain cost is one package.
- Pin the exact version.

SMTP considerations (the DKIM point is from RFC 8058. The rest is general SMTP practice from RFC 5321/3464, not re-read today, so treat as inference):

- If our SMTP relay does not DKIM-sign for us, sign in-process with our domain key so the unsubscribe headers are covered.
- SMTP gives no delivery, open, click, or complaint webhooks. Only synchronous accept/reject: 5xx is a hard failure, 4xx is retry-later. Async bounces arrive as DSN emails to the Return-Path, which would need an inbound mailbox and DSN parsing (out of scope, so SMTP-module events are limited to "accepted" or "rejected").
- Use the queue id or our own `Message-ID` header as the provider id.
- SES SMTP endpoints are `email-smtp.{region}.amazonaws.com` (not in every region), if someone points the SMTP module at SES. Source: https://docs.aws.amazon.com/general/latest/gr/ses.html

---

## Open items (UNVERIFIED)

1. Which headers SES Easy DKIM, Resend, and Postmark sign. Test via `h=` tag.
2. Resend send-API response for a suppressed recipient. Svix timestamp tolerance (5 min in libraries).
3. Postmark numeric API rate limit.
4. Resend webhook: which response codes count as success.
