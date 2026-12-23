# Shopify

Brings in orders and refunds as they happen. An order has the same id the storefront's own event uses, so the two count once.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Shopify, bringing in

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Webhook secret | Secret, kept encrypted. |
| Events | One per line, topic: event, such as orders/create: Order Completed. |

**Setting it up**

1. For webhooks you add in Shopify admin under Settings, Notifications, Webhooks: the key shown there that your webhooks are signed with.
2. For an app's webhooks: the app's client secret.
3. Subscribe to orders/create, in JSON, sending to this source's address.
4. Subscribe to refunds/create and orders/cancelled the same way, so refunds and cancelled orders come off your sales.
5. With the Olanva tag on your store, each order carries the visit that made it.

## Its code

In [`src`](src): `index.ts`, `part.ts`, and `shopify/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
