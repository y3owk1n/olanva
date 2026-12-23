# ClickHouse

Keeps a copy of every event, and the people behind them, in your own ClickHouse. It is loaded in batches from Olanva's log, not event by event.

> **How far it's tested:** Tested against a real ClickHouse server.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## ClickHouse

- **What it is:** Warehouse.
- **Sends to:** `*.clickhouse.cloud`.
- **Only about people who allow:** analytics.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Password | Secret, kept encrypted. |
| URL | The HTTP interface, such as https://abc.clickhouse.cloud:8443. |
| Database | `default` unless changed. |
| User | `default` unless changed. |

**Setting it up**

1. A user that can create tables and insert, select and delete in the database.

## Its code

In [`src`](src): `clickhouse/` and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
