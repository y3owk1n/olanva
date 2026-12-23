# Meta

Facebook and Instagram ads: the Conversions API and the Pixel under one event id, custom audiences, and what the ads cost. The Pixel's automatic events are off, so it sends only what you route to it.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Meta

- **What it is:** Ad platform.
- **Sends to:** `graph.facebook.com` and `connect.facebook.net`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, name, city, state, postcode, country, and your own id for them.
- **Ad clicks it is matched by:** `fbclid`.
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
| Access token | Secret, kept encrypted. In Events Manager, the dataset's Settings tab, under Conversions API: Generate access token. |
| Pixel id | In Events Manager under Data sources. Digits only. |

**Setting it up**

1. In Meta Events Manager, open Data sources and pick the dataset (pixel) your site uses. Its id is under the name.
2. Open its Settings tab. Under Conversions API, choose Generate access token, and copy it.
3. Paste both here. The token is saved encrypted and never shown again.

## Meta custom audiences

- **What it is:** Ad platform, which takes audiences.
- **Sends to:** `graph.facebook.com`.
- **Only about people who allow:** marketing.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. A system user's token with ads_management on the ad account. |
| Ad account id | In Ads Manager, the number by the account name. Without act_. |

**Setting it up**

1. In Business Settings, under Users, System users, make a system user with the ad account as an asset and full control.
2. Generate a token for it with ads_management. Paste it here with the ad account id.
3. Someone with a role on the ad account must accept Meta's Custom Audience terms once. Check connection says if they have not.

## Meta Ads spend

- **How:** What each campaign cost each day, read every hour.
- **Reads from:** `graph.facebook.com`.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. |
| Ad account id | In Ads Manager, the number in the account menu at the top. Digits only. |

**Setting it up**

1. In Meta Business settings, open Users, then System users, and add one. Give it your ad account, with permission to view performance.
2. Choose Generate token for it, pick your app, and tick ads_read. Copy the token.
3. In Ads Manager, copy the ad account's id from the account menu.

## Meta lead forms

Adds each person who sends the form in your Facebook or Instagram ad, with its campaign.

- **How:** Read every five minutes, for what changed.
- **Reads from:** `graph.facebook.com`.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. |
| Page id | On your Facebook Page, under About, Page transparency. Digits only. |
| Counts as | `Lead Created` unless changed. |
| My form's privacy notice says my ad tools hear how a lead turned out |  |

**Setting it up**

1. In Meta Business settings, open Users, then System users, and add one. Give it your Page and your ad account.
2. Choose Generate token for it, pick your app, and tick leads_retrieval, pages_show_list, pages_read_engagement, pages_manage_ads and ads_management. Copy the token.
3. If your business limits who sees leads, open Integrations, Leads access, and add the system user there.
4. New leads are read every five minutes, from now on.

## Its code

In [`src`](src): `index.ts`, `meta-audiences.ts`, `meta-lead-forms.ts`, `meta-spend.ts`, and `meta/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
