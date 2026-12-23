# WooCommerce

Brings in orders and refunds as they happen. Order and customer numbers start at 1 in every shop, so a second shop's are kept apart by its name.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## WooCommerce, bringing in

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Webhook secret | Secret, kept encrypted. |
| Paid order event | The event a paid order becomes. `Order Completed` unless changed. |
| Refunded order event | The event a refunded order becomes. `Order Refunded` unless changed. |

**Setting it up**

1. In WordPress, open WooCommerce, Settings, Advanced, Webhooks, and add a webhook.
2. Topic Order updated, API version 3, delivering to this source's address. Add a second for Order created.
3. Type a secret of your own in Secret, and paste the same here.

## Its code

In [`src`](src): `index.ts` and `woocommerce/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
