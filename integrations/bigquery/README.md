# BigQuery

Keeps a copy of every event, and the people behind them, in your own BigQuery. It is loaded in batches from Olanva's log, not event by event, and can answer audience questions with a read only query.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## BigQuery

- **What it is:** Warehouse.
- **Sends to:** `bigquery.googleapis.com` and `oauth2.googleapis.com`.
- **Only about people who allow:** analytics.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Service account key | Secret, kept encrypted. JSON key of a service account with BigQuery Data Editor on the dataset and Job User on the project. |
| Project |  |
| Dataset | Make it first, in the location you want. |
| Location | Optional. The dataset's location, such as EU or asia-southeast1. |

**Setting it up**

1. Make the dataset first.
2. IAM: a service account with BigQuery Data Editor on the dataset and BigQuery Job User on the project.
3. Keys: add a JSON key and paste the file.

## Its code

In [`src`](src): `bigquery/` and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
