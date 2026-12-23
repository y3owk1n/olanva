# Reddit

Tells Reddit Ads about sales and leads by its Conversions API, with the click that brought each person.

> **How far it's tested:** Built from the fields other tools send it, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Reddit

- **What it is:** Ad platform.
- **Sends to:** `ads-api.reddit.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, and your own id for them.
- **Ad clicks it is matched by:** `rdt_cid`.
- **Oldest event it takes:** 7 days.

| What happens | What it hears |
| --- | --- |
| Products Searched | `SEARCH` |
| Product Viewed | `VIEW_CONTENT` |
| Product Added | `ADD_TO_CART` |
| Product Added to Wishlist | `ADD_TO_WISHLIST` |
| Order Completed | `PURCHASE` |
| Lead Created | `LEAD` |
| Signed Up | `SIGN_UP` |

| Setting | |
| --- | --- |
| Conversion access token | Secret, kept encrypted. In Reddit Ads, Events Manager, Conversions API: Generate access token. |
| Pixel id | In Reddit Ads, Events Manager, beside your pixel. |

**Setting it up**

1. In Reddit Ads, open Events Manager and copy your pixel's id.
2. Under Conversions API, generate an access token. This needs an admin of the ad account.
3. Paste both here. If Reddit's own pixel is on your site too, take off the events it sends that you send here, or each counts twice.

## Its code

In [`src`](src): `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
