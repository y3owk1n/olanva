# Customer.io

Keeps Customer.io's people and segments up to date from audiences, with chosen events for its campaigns. It never makes a person Customer.io doesn't have.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Customer.io

- **What it is:** Messaging, which takes audiences.
- **Sends to:** `track.customer.io`, `track-eu.customer.io`, `api.customer.io`, and `api-eu.customer.io`.
- **Only about people who allow:** marketing.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| API key | Secret, kept encrypted. A private key, which serves both the Track and App APIs. |
| Traits | Traits to set on each person, such as first_name or plan. Comma separated. |

**Setting it up**

1. In Customer.io, under Account settings, API credentials, create an App API key for the workspace.
2. Each audience becomes a manual segment of its name. Only people already in Customer.io join it, so the sync never adds anyone Customer.io could message. Someone who reaches Customer.io later joins within a day.
3. Events you choose go to people by your user id, the id they have in Customer.io. Someone known only by email there gets no events, and neither does a user id that is an email.

## Its code

In [`src`](src): `customerio.ts` and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
