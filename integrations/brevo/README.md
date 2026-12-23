# Brevo

Keeps Brevo lists and contact details up to date from audiences, with chosen events. It never adds a contact, so nobody is messaged who wasn't before.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Brevo

- **What it is:** Messaging, which takes audiences.
- **Sends to:** `api.brevo.com`.
- **Only about people who allow:** marketing.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| API key | Secret, kept encrypted. Under SMTP and API, API keys. |
| Attributes | A trait and the contact attribute it fills, one a line, such as first_name: FIRSTNAME. Each attribute must exist in Brevo. |

**Setting it up**

1. In Brevo, under SMTP and API, API keys, create a key. If Brevo blocks unknown IP addresses, allow this server's.
2. Each audience becomes a Brevo list of its name, in a folder called Olanva. Only contacts already in Brevo join it.
3. Events you choose go to contacts Brevo already has, named in lower case with underscores, such as order_completed.

## Its code

In [`src`](src): `brevo.ts` and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
