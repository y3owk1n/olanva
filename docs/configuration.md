# Configuration

Settings are environment variables. With Compose, set them in `deploy/.env` and
run `docker compose up -d` to apply them.

## Required

| Setting | What it is |
| --- | --- |
| `FW_PUBLIC_URL` | Where people open the console, such as `https://fluxwren.shop.example`. Signing in from any other address is refused. |
| `FW_SECRET_KEY` | Encrypts the keys saved for your tools. 32 random bytes in base64. Keep a copy. |
| `FW_AUTH_SECRET` | Signs console sessions. Changing it signs everyone out. |
| `FW_DB_PASSWORD` | The password for the bundled Postgres. Use only letters and digits. |
| `FW_S3_ACCESS_KEY`, `FW_S3_SECRET_KEY` | The keys for the bundled object storage. |

## Optional

| Setting | Default | What it is |
| --- | --- | --- |
| `FW_COLLECTOR_URL` | none | Where sites reach the collector. Filled into the steps you send a developer. |
| `FW_API_PORT` | `8081` | The port for the console. `127.0.0.1:8081` keeps it on this machine. |
| `FW_INGEST_PORT` | `8080` | The port for the collector, in the same form. |
| `FW_TRUSTED_PROXIES` | private addresses | Whose `X-Forwarded-For` to believe. A list of ranges, or `all` when a platform such as Vercel forwards to the collector. |
| `FW_SMTP_URL`, `FW_MAIL_FROM` | none | Sends alerts by email. Without them, alerts go to Slack only. |
| `FW_RATES_URL` | the European Central Bank | Where daily exchange rates are read from, for sales in other currencies. A mirror of its file, or `off`. |
| `FW_EVENT_RETENTION_DAYS` | `90` | How long the console keeps events and what was sent. Performance and Journeys go back this far. |
| `FW_RAW_RETENTION_DAYS` | `90` | How long the raw log is kept. It is what a replay past the console's events reads. |
| `FW_ROLLUP_DAYS` | `90` | How far back an audience can look. |
| `FW_NPM_REGISTRY` | npm | Where [plugins](plugins.md) are looked up and installed from. |
| `FW_PLUGIN_INDEX` | none | The URL of a [plugin index](plugins.md#the-plugin-index). |
| `FW_IMAGE` | `fluxwren:local` | The image to run. |

## Your own Postgres or S3

`deploy/compose.yaml` starts both and points Fluxwren at them. To use your own,
change these in that file:

| Setting | What it is |
| --- | --- |
| `DATABASE_URL` | A user that can create tables and roles, as `setup` does both. Tested on Postgres 18. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | Any S3 compatible storage. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Its keys. `setup` creates the bucket if it isn't there. |
