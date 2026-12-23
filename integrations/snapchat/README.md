# Snapchat

Tells Snapchat about sales and leads by its Conversions API. Snapchat takes only its own event names.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Snapchat

- **What it is:** Ad platform.
- **Sends to:** `tr.snapchat.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, name, city, state, postcode, country, and your own id for them.
- **Ad clicks it is matched by:** `ScCid`.
- **Oldest event it takes:** 7 days.
- **Tests:** checked by the tool and not counted.

| What happens | What it hears |
| --- | --- |
| Products Searched | `SEARCH` |
| Product List Viewed | `LIST_VIEW` |
| Product Viewed | `VIEW_CONTENT` |
| Product Added | `ADD_CART` |
| Product Added to Wishlist | `ADD_TO_WISHLIST` |
| Checkout Started | `START_CHECKOUT` |
| Payment Info Entered | `ADD_BILLING` |
| Order Completed | `PURCHASE` |
| Signed Up | `SIGN_UP` |
| Trial Started | `START_TRIAL` |
| Subscription Started | `SUBSCRIBE` |

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. In Snap Ads Manager, Business Details, under Conversions API Tokens. |
| Pixel id | Your Snap Pixel's id, from Snap Events Manager. |

**Setting it up**

1. Copy the id of the Snap Pixel your site uses, from Snap Events Manager.
2. In Snap Ads Manager, open Business Details. Under Conversions API Tokens, choose Generate Token and copy it. This needs an organization admin.
3. Paste both here, then send a test. Snap checks the test events without counting them.

## Snapchat Ads spend

- **How:** What each campaign cost each day, read every hour.
- **Reads from:** `adsapi.snapchat.com` and `accounts.snapchat.com`.

| Setting | |
| --- | --- |
| Client id | Secret, kept encrypted. |
| Client secret | Secret, kept encrypted. |
| Refresh token | Secret, kept encrypted. |
| Ad account id | In Snapchat Ads Manager, under Ad accounts. |

**Setting it up**

1. In Snapchat Ads Manager, open Business details, and under Business API make an OAuth app. Copy its client id and secret.
2. Sign in to it once with the scope snapchat-marketing-api, as Snapchat's Authentication page shows, and copy the refresh token it gives. It doesn't end by itself.
3. Copy the ad account's id from Ad accounts.

## Its code

In [`src`](src): `index.ts`, `snapchat-spend.ts`, and `snapchat/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
