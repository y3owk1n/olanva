# Stripe

Brings in payments and refunds as they happen. Signatures older than five minutes are refused, as Stripe's own libraries do.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Stripe, bringing in

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Signing secret | Secret, kept encrypted. |
| Events | One per line, Stripe event: event, such as invoice.paid: Order Completed. |

**Setting it up**

1. In Stripe, Developers, Webhooks, add an endpoint with this source's address and the events checkout.session.completed, checkout.session.async_payment_succeeded, invoice.paid, invoice_payment.paid and refund.created.
2. A Payment Link on your site carries the visit by itself. If your server makes the checkout, give it client_reference_id, and subscription_data.metadata.olanva_id for a subscription, with the visitor's id from olanva.fromRequest(req).anonymousId.
3. Copy the endpoint's signing secret, which starts with whsec_.

## Its code

In [`src`](src): `index.ts`, `part.ts`, and `stripe/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
