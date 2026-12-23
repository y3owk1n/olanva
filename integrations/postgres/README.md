# Postgres

Keeps a copy of every event, and the people behind them, in a Postgres of your own. It is loaded in batches from Olanva's log, not event by event.

> **How far it's tested:** Tested against a real Postgres server.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Postgres

- **What it is:** Warehouse.
- **Sends to:** the address you give it.
- **Only about people who allow:** analytics.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Connection URL | Secret, kept encrypted. postgres://user:password@host:5432/database. |
| Schema | Made when missing. `olanva` unless changed. |

**Setting it up**

1. A user that can create tables in the schema, or create the schema.

## Its code

In [`src`](src): `index.ts` and `postgres/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
