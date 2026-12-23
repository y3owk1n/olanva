# LinkedIn

Tells LinkedIn about sales and leads by its Conversions API, and reads what the ads cost. LinkedIn's tokens end after 60 days, and Olanva warns before they do.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## LinkedIn

- **What it is:** Ad platform.
- **Sends to:** `api.linkedin.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, and name.
- **Ad clicks it is matched by:** `li_fat_id`.
- **Oldest event it takes:** 90 days.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. A token with the rw_conversions scope, from a LinkedIn app with Conversions API access. It lasts 60 days. |
| Conversion rules | One line per event, its name then the rule id. |

**Setting it up**

1. In Campaign Manager, open Analyze, then Conversion tracking, and create a conversion with Conversions API as its method. Its id is the number after /conversions/ in the address.
2. Get an access token with the rw_conversions scope from a LinkedIn developer app that has Conversions API access.
3. Paste the token here, then list each event with its conversion id. LinkedIn has no test mode, so check a conversion arrives in Campaign Manager.

## LinkedIn Ads spend

- **How:** What each campaign cost each day, read every hour.
- **Reads from:** `api.linkedin.com`.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. |
| Ad account id | In Campaign Manager, the number under the account's name. Digits only. |

**Setting it up**

1. In LinkedIn's developer portal, open your app, or make one, and ask for the Advertising API under Products.
2. Open Docs and tools, then OAuth token tools, and make a token with r_ads and r_ads_reporting. It lasts 60 days, then you make another.
3. In Campaign Manager, copy the number under the ad account's name.

## Its code

In [`src`](src): `index.ts`, `linkedin-spend.ts`, and `linkedin/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
