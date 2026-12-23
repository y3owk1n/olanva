# TikTok

The Events API and the Pixel under one event id, custom audiences, and what the ads cost.

> **How far it's tested:** Not tried against a real account yet. TikTok's docs didn't all load, so the audience and cost parts are built from other open source connectors that agree with each other.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## TikTok

- **What it is:** Ad platform.
- **Sends to:** `business-api.tiktok.com` and `analytics.tiktok.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, name, postcode, and your own id for them.
- **Ad clicks it is matched by:** `ttclid`.
- **On your pages:** it can run there too, under the same event id, so nothing counts twice.
- **Oldest event it takes:** 7 days.
- **Tests:** with a test code from the tool.

| What happens | What it hears |
| --- | --- |
| Products Searched | `Search` |
| Product Viewed | `ViewContent` |
| Product Added | `AddToCart` |
| Product Added to Wishlist | `AddToWishlist` |
| Checkout Started | `InitiateCheckout` |
| Payment Info Entered | `AddPaymentInfo` |
| Order Completed | `Purchase` |
| Signed Up | `CompleteRegistration` |
| Lead Created | `Lead` |
| Trial Started | `StartTrial` |
| Subscription Started | `Subscribe` |

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. In TikTok Events Manager, the pixel's Settings tab: Generate access token. |
| Offline event set's access token | Secret, kept encrypted. Only if it has its own. In the offline event set's Settings tab: Generate access token. |
| Pixel code | In TikTok Events Manager under Web events. Capital letters and digits. |
| CRM event set id | Optional. In TikTok Events Manager under CRM events, for leads and deals from a connected CRM. |
| Offline event set id | Optional. For sales in a store or by phone. In TikTok Events Manager, choose Connect data source, then Offline. The id is under its name. |

**Setting it up**

1. In TikTok Events Manager, open Web events and pick your pixel. The pixel code is under its name.
2. Open its Settings tab and choose Generate access token under Events API. Copy it.
3. Paste both here. TikTok has no way to check a token without an event, so send a test with a test code from its Test events tab.

## TikTok custom audiences

- **What it is:** Ad platform, which takes audiences.
- **Sends to:** `business-api.tiktok.com`.
- **Only about people who allow:** marketing.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. A Business API token with audience management for the advertiser. |
| Advertiser id | In TikTok Ads Manager, under the account name. Digits only. |

**Setting it up**

1. In the TikTok API for Business portal, make an app with audience management, and authorise it for your advertiser.
2. Paste its access token and the advertiser id here. TikTok shows ads to a list once 1,000 of its people are on TikTok.

## TikTok Ads spend

- **How:** What each campaign cost each day, read every hour.
- **Reads from:** `business-api.tiktok.com`.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. |
| Advertiser id | In TikTok Ads Manager, the number beside your account's name. Digits only. |

**Setting it up**

1. In TikTok API for Business, make an app that may read reports and ad accounts, and wait for TikTok to approve it.
2. Open the app's advertiser authorization link, choose your ad account, and swap the code it gives for a long-term access token.
3. In TikTok Ads Manager, copy the advertiser id beside your account's name.

## Its code

In [`src`](src): `index.ts`, `tiktok-audiences.ts`, `tiktok-spend.ts`, and `tiktok/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
