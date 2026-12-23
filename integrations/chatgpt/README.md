# ChatGPT Ads

Tells ChatGPT Ads about sales and leads, from the server and by its pixel, and reads what the ads cost. One event OpenAI refuses fails all sent with it, so a refused batch is halved until the bad one stands alone.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## ChatGPT Ads

- **What it is:** Ad platform.
- **Sends to:** `bzr.openai.com` and `bzrcdn.openai.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, name, and your own id for them.
- **Ad clicks it is matched by:** `oppref`.
- **On your pages:** it can run there too, under the same event id, so nothing counts twice.
- **Oldest event it takes:** 7 days.
- **Tests:** checked by the tool and not counted.

| What happens | What it hears |
| --- | --- |
| Product List Viewed | `contents_viewed` |
| Product Viewed | `contents_viewed` |
| Product Added | `items_added` |
| Checkout Started | `checkout_started` |
| Order Completed | `order_created` |
| Signed Up | `registration_completed` |
| Lead Created | `lead_created` |
| Appointment Booked | `appointment_scheduled` |
| Demo Booked | `appointment_scheduled` |
| Trial Started | `trial_started` |
| Subscription Started | `subscription_created` |

| Setting | |
| --- | --- |
| Conversions API key | Secret, kept encrypted. In ChatGPT Ads Manager, under Conversions, made for this pixel. |
| Pixel id | In ChatGPT Ads Manager, under Conversions. |

**Setting it up**

1. In ChatGPT Ads Manager, open Conversions and create a pixel. Copy its id.
2. Create a Conversions API key for that pixel and copy it.
3. Paste both here, then send a test. OpenAI checks the test events without counting them.

## ChatGPT Ads spend

- **How:** What each campaign cost each day, read every hour.
- **Reads from:** `api.ads.openai.com`.

| Setting | |
| --- | --- |
| API key | Secret, kept encrypted. |

**Setting it up**

1. In ChatGPT Ads Manager, open Settings and create an Advertiser API key. A read only one is enough.
2. It is made for one ad account, so connect each account you have.

## Its code

In [`src`](src): `chatgpt/`, `index.ts`, and `spend.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
