# Microsoft Ads

Tells Microsoft Advertising about conversions by its UET Conversions API, from the server.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Microsoft Ads

- **What it is:** Ad platform.
- **Sends to:** `capi.uet.microsoft.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email, phone, and your own id for them.
- **Ad clicks it is matched by:** `msclkid`.
- **Oldest event it takes:** 90 days.

| What happens | What it hears |
| --- | --- |
| Products Searched | `search` |
| Product Viewed | `view_item` |
| Product Added | `add_to_cart` |
| Checkout Started | `begin_checkout` |
| Order Completed | `purchase` |
| Signed Up | `sign_up` |
| Lead Created | `submit_lead_form` |

| Setting | |
| --- | --- |
| Conversions API token | Secret, kept encrypted. On the UET tag, choose Use Conversions API, then Copy token. |
| UET tag id | In Microsoft Advertising under Tools, then UET tag. Digits only. |

**Setting it up**

1. In Microsoft Advertising, open Tools, then UET tag, and edit your tag. Its id is in the list.
2. Choose Save and next, then Use Conversions API under Set up tagging, and Copy token.
3. Paste both here. Microsoft has no test mode, so check the tag's status in Microsoft Advertising after a test send.

## Its code

In [`src`](src): `index.ts` and `microsoft-ads/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
