# Pinterest

Tells Pinterest about sales and leads by its Conversions API.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Pinterest

- **What it is:** Ad platform.
- **Sends to:** `api.pinterest.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, name, city, state, postcode, country, and your own id for them.
- **Ad clicks it is matched by:** `epik`.
- **Oldest event it takes:** 7 days.
- **Tests:** checked by the tool and not counted.

| What happens | What it hears |
| --- | --- |
| Products Searched | `search` |
| Product List Viewed | `view_category` |
| Product Viewed | `view_content` |
| Product Added | `add_to_cart` |
| Product Added to Wishlist | `add_to_wishlist` |
| Checkout Started | `initiate_checkout` |
| Payment Info Entered | `add_payment_info` |
| Order Completed | `checkout` |
| Signed Up | `signup` |
| Lead Created | `lead` |
| Trial Started | `start_trial` |
| Subscription Started | `subscribe` |

| Setting | |
| --- | --- |
| Conversion access token | Secret, kept encrypted. Generated in Pinterest Ads Manager for the Conversions API. |
| Ad account id | Your Pinterest ad account's id. Digits only. |

**Setting it up**

1. Find your ad account's id in Pinterest Ads Manager. It is digits only.
2. Generate a conversion access token for the Conversions API in Ads Manager. You need to own the ad account, or hold its Admin, Analyst, Audience or Campaign role.
3. Paste both here, then send a test. Pinterest marks the test events so they don't count.

## Its code

In [`src`](src): `index.ts` and `pinterest/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
