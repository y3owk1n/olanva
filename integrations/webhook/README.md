# Webhooks

For any tool that isn't listed. One part sends events to an address of yours, signed so you can tell they are ours. The other takes signed requests from any app and lets you say which field is which.

> **How far it's tested:** Tested against servers of our own.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Webhook

- **Sends to:** the address you give it.
- **Only about people who allow:** whatever you pick when you add it.
- **Oldest event it takes:** 5 years.
- **Tests:** sent as a test event.

| Setting | |
| --- | --- |
| Signing secret | Secret, kept encrypted. Optional. Signs each body with HMAC-SHA256 in the X-Olanva-Signature header. |
| Authorization | Secret, kept encrypted. Optional. Sent as the Authorization header, such as Bearer and a token. |
| URL | Where to POST events. |
| Headers | Sent with every request. Anyone who can read the config sees these, so put credentials under Authorization. |
| One event per request | For tools like Zapier, Make or n8n that read one event at a time. Events can arrive out of order. Off sends up to 100 at once as { batch: [...] }. |

## Any webhook, bringing in

Takes what Zapier, Make, a checkout or a form sends, and finds who it was and how much.

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |
| Amounts are in cents, such as 2599 for 25.99 |  |
| Currency | For amounts that come without one, such as USD. Optional. |
| Only when | For an app that sends other things here too. A field and its value, such as event=order.success. What doesn't fit is left out. Optional. |
| Order or record number | Only when it isn't found by itself. Its place in what is sent, such as customer.email. Optional. |
| Email | Only when it isn't found by itself. Its place in what is sent, such as customer.email. Optional. |
| Phone | Only when it isn't found by itself. Its place in what is sent, such as customer.email. Optional. |
| Amount | Only when it isn't found by itself. Its place in what is sent, such as customer.email. Optional. |

**Setting it up**

1. Connect here first. The next page shows an address of your own. Anyone who has it can add events, so share it with that app only.
2. Paste it where the app asks for a webhook, or in a webhook step of Zapier, Make or n8n.
3. Send a test, then look under Events. The email, phone, name, amount, currency, order number, campaign and ad click are found by themselves. Nothing else is kept.

## Signed webhook, bringing in

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Signing secret | Secret, kept encrypted. |
| Signature header | The request header that carries the signature, such as typeform-signature. |
| Signature prefix | Text before the signature, such as sha256=. |
| Signature encoding | `hex` unless changed. |
| Event name | What each webhook becomes, such as Form Submitted. |
| Id field | The field holding the record's id, such as event_id. |
| The site's own event uses this id too |  |
| Time field | Optional. |
| Email field | Optional. |
| Phone field | Optional. |
| User id field | Optional. |
| Properties from | The object whose fields become the event's properties. Optional. |
| Consent fields | One per line, purpose: field, such as marketing: answers.ads_ok. |

**Setting it up**

1. In the app's webhook settings, copy its signing secret, or set one.
2. Note the request header it puts the signature in.

## Its code

In [`src`](src): `any-webhook/`, `index.ts`, `signed-webhook/`, and `webhook/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
