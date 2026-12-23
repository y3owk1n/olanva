# WhatsApp

Ties a chat to the visit or ad it came from.

1. **WhatsApp** adds a short code to the first message of the WhatsApp links on your site. You type it into Leads when someone writes.
2. **WhatsApp Business** reads the code by itself, for a number on Meta's WhatsApp Business Platform. It also hears of people who came from an ad that opens WhatsApp and never saw your site.
3. **WhatsApp ad results** tells Meta which of those became good leads or sales.

What people write is never kept. For a QR code or a button of your own, use `olanva.plugin("whatsapp", ...)`.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## WhatsApp, bringing in

Ties each chat to the visit and ad it came from.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| A tap counts as | `WhatsApp Opened` unless changed. |
| First message | Used where a WhatsApp link on your site has no message of its own. Visitors can change it before they send. `Hi! I have a question.` unless changed. |

**Setting it up**

1. Nothing changes on your site. A tap on any WhatsApp link there adds a short code to the message, such as (Ref K7P2Q).
2. When someone writes and is worth following up, open Leads, choose Add from a chat and type the code. Olanva then knows which visit and ad brought them. With WhatsApp Business connected too, this happens by itself.

## WhatsApp Business

Adds a lead by itself when someone writes from your site or an ad.

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| App secret | Secret, kept encrypted. |
| Verify token | Secret, kept encrypted. |
| A chat counts as | `Lead Created` unless changed. |
| My privacy notice says my ad tools hear of people who message me from an ad |  |

**Setting it up**

1. This needs the WhatsApp Business Platform (the API), not only the WhatsApp Business app. In developers.facebook.com, open the app your number is on. App secret is under App settings, Basic.
2. Make up a verify token, any long word. You type the same one in both places.
3. Connect here first. The next page shows this source's address.
4. Back in the app, open WhatsApp, Configuration. Paste the address and the verify token, save, and subscribe to messages. The app has to be live.
5. What people write isn't kept. Only the code, the ad, the name and the number are, and only for chats that have a code or came from an ad.

## WhatsApp ad results

- **What it is:** Ad platform.
- **Sends to:** `graph.facebook.com`.
- **Only about people who allow:** marketing.
- **Ad clicks it is matched by:** `ctwa_clid`.
- **Oldest event it takes:** 7 days.

| What happens | What it hears |
| --- | --- |
| Lead Created | `LeadSubmitted` |
| Lead Qualified | `QualifiedLead` |
| Deal Won | `Purchase` |
| Order Completed | `Purchase` |
| Checkout Started | `InitiateCheckout` |
| Product Added | `AddToCart` |
| Product Viewed | `ViewContent` |

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. A system user's token with whatsapp_business_management and whatsapp_business_manage_events. |
| Dataset id | In Events Manager, the dataset linked to your WhatsApp account. Digits only. |
| WhatsApp Business account id | In WhatsApp Manager, under Account settings. Digits only. |

**Setting it up**

1. This tells Meta which chats from ads that open WhatsApp became good leads or sales. It works with WhatsApp Business connected under Sources.
2. In Events Manager, find the dataset linked to your WhatsApp account, or link one, and copy its id.
3. In Meta Business settings, make a system user's token with whatsapp_business_management and whatsapp_business_manage_events.

## Its code

In [`src`](src): `business.ts`, `index.ts`, `part.ts`, and `results.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
