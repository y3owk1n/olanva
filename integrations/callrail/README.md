# CallRail

Each new caller is a lead, with the ad, link or page CallRail saw them come by. Someone's first call counts, and a call you mark a good lead counts as qualified. Calls you make, hidden numbers and calls marked not a lead are left out.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## CallRail, bringing in

Adds each new caller as a lead, with the ad or page that brought them.

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Signing key | Secret, kept encrypted. |
| A first call counts as | `Lead Created` unless changed. |
| Count every call | Off, only someone's first call counts, as most calls after it are the same lead. |
| A call you mark a good lead counts as | `Lead Qualified` unless changed. |

**Setting it up**

1. In CallRail, open Settings, Integrations, Webhooks for the company. Copy the signing key at the bottom.
2. Connect here first. The next page shows this source's address.
3. Back in CallRail, paste the address under Post-Call and under Call Modified, and save.
4. A call shows here up to 20 minutes after it ends. CallRail doesn't send again what didn't arrive.

## Its code

In [`src`](src): `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
