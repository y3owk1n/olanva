# Snowflake

Keeps a copy of every event, and the people behind them, in your own Snowflake. It is loaded in batches from Olanva's log, not event by event.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Snowflake

- **What it is:** Warehouse.
- **Sends to:** `*.snowflakecomputing.com`.
- **Only about people who allow:** analytics.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Private key | Secret, kept encrypted. PEM of the key pair whose public key is set on the user. |
| Programmatic access token | Secret, kept encrypted. Instead of a key pair. |
| Account | The account identifier, such as myorg-myaccount. |
| User |  |
| Database | As Snowflake stores it, usually uppercase. |
| Schema | `OLANVA` unless changed. |
| Warehouse | The compute warehouse that runs the loads. |
| Role | Optional. The user's default role otherwise. |

**Setting it up**

1. A user with a key pair, or a programmatic access token, and a role that can create tables in the schema.
2. Make the schema first.

## Its code

In [`src`](src): `index.ts` and `snowflake/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
