# Klaviyo

Keeps Klaviyo lists and profile details up to date from audiences, with chosen events for its flows.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Klaviyo

- **What it is:** Messaging, which takes audiences.
- **Sends to:** `a.klaviyo.com`.
- **Only about people who allow:** marketing.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Private API key | Secret, kept encrypted. With full access to Profiles, Lists, Events and Data privacy, and read access to Accounts. |
| Traits | Traits to set on each person, such as first_name or plan. Comma separated. |

**Setting it up**

1. In Klaviyo, under Settings, API keys, create a private key with full access to Profiles, Lists and Data privacy, and read access to Accounts.
2. Each audience becomes a Klaviyo list of its name. People are added without subscribing them, so a flow sends only to those who consented in Klaviyo.
3. Events you choose arrive as Klaviyo metrics, so a flow can start from them. Orders, checkouts and products go by Klaviyo's own names, such as Placed Order. The key needs Events write access too.

## Its code

In [`src`](src): `index.ts` and `klaviyo.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
