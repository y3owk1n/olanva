# GoHighLevel

Each deal won in a client's sub-account comes in as a sale, with who it was and the Google or Facebook click GoHighLevel kept for them. So a deal closed weeks later still counts for the ad that started it.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## GoHighLevel, bringing in

Brings each deal won in, with the ad click GoHighLevel kept for it.

- **How:** Read every five minutes, for what changed.
- **Reads from:** `services.leadconnectorhq.com`.

| Setting | |
| --- | --- |
| Token | Secret, kept encrypted. |
| Location id | In the sub-account, under Settings, Business profile. It is in the address too, after /location/. |
| Currency | What the deals are in, such as USD, as GoHighLevel doesn't say. |
| Won deal event | The event a deal won after connecting becomes. `Deal Won` unless changed. |

**Setting it up**

1. In the client's sub-account, open Settings, Private integrations, and make one with the scopes opportunities.readonly and contacts.readonly. Copy its token.
2. Copy the location id from Settings, Business profile.
3. The last 1,000 deals made are looked through every five minutes. Connect each client in their own workspace.

## Its code

In [`src`](src): `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
