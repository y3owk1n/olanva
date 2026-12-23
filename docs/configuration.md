# Configuration

Settings are environment variables. With Compose, set them in `deploy/.env` and
run `docker compose up -d` to apply them.

## Required

| Setting | What it is |
| --- | --- |
| `OLANVA_PUBLIC_URL` | Where people open the console, such as `https://olanva.shop.example`. Signing in from any other address is refused. |
| `OLANVA_SECRET_KEY` | Encrypts the keys saved for your tools. 32 random bytes in base64. Keep a copy. |
| `OLANVA_AUTH_SECRET` | Signs console sessions. Changing it signs everyone out. |
| `OLANVA_DB_PASSWORD` | The password for the bundled Postgres. Use only letters and digits. |
| `OLANVA_S3_ACCESS_KEY`, `OLANVA_S3_SECRET_KEY` | The keys for the bundled object storage. |

## Optional

| Setting | Default | What it is |
| --- | --- | --- |
| `OLANVA_COLLECTOR_URL` | none | Where sites reach the collector. Filled into the steps you send a developer. |
| `COMPOSE_PROFILES` | none | `https` starts the proxy that comes with Olanva. `install.sh` sets it. |
| `OLANVA_HOSTS` | none | The addresses that proxy answers on and gets certificates for, such as `olanva.shop.example, collector.shop.example`. |
| `OLANVA_API_PORT` | `127.0.0.1:8081` | The port for the console, on this machine only. `8081` opens it to the network. |
| `OLANVA_INGEST_PORT` | `127.0.0.1:8080` | The port for the collector, in the same form. |
| `OLANVA_TRUSTED_PROXIES` | private addresses | Whose `X-Forwarded-For` to believe. A list of ranges, or `all` when a platform such as Vercel forwards to the collector. The console never believes `all`. If people reach it from a private network, list your proxy's own address here, or its limit on wrong passwords can be fooled. |
| `OLANVA_SMTP_URL`, `OLANVA_MAIL_FROM` | none | Sends alerts by email. Without them, alerts go to Slack only. |
| `OLANVA_RATES_URL` | the European Central Bank | Where daily exchange rates are read from, for sales in other currencies. A mirror of its file, or `off`. |
| `OLANVA_EVENT_RETENTION_DAYS` | `90` | How long the console keeps events and what was sent. Performance and Journeys go back this far. Keep 400 to compare with last year. |
| `OLANVA_RAW_RETENTION_DAYS` | `90` | How long the raw log is kept. It is what a replay past the console's events reads. |
| `OLANVA_ROLLUP_DAYS` | `90` | How far back an audience can look. |
| `OLANVA_SSO_ISSUER`, `OLANVA_SSO_CLIENT_ID`, `OLANVA_SSO_CLIENT_SECRET` | none | [Your company's sign-in](accounts.md#your-companys-sign-in). Set all three. |
| `OLANVA_SSO_NAME` | `your company` | What its button says. |
| `OLANVA_SSO_ONLY` | `false` | `true` turns passwords off. |
| `OLANVA_SSO_SIGN_UP` | `false` | `true` makes an account for anyone your company lets in. |
| `OLANVA_SSO_GROUPS_CLAIM` | `groups` | Where the token lists someone's [directory groups](accounts.md#let-the-directory-say-who-is-in-what). |
| `OLANVA_SSO_SCOPES` | none | More scopes to ask for, with spaces between. |
| `OLANVA_SESSION_HOURS` | `168` | How long someone stays signed in without coming back. |
| `OLANVA_METRICS_TOKEN` | none | Opens `/metrics` on the console's address to your [monitoring](operations.md#watch-it). |
| `OLANVA_SOURCE_LIMIT` | none | The most events a second one source may send each collector. |
| `OLANVA_DB_CACHE` | `512MB` | The bundled Postgres' cache. About a quarter of the server's memory. |
| `OLANVA_DB_POOL` | `10` | The most connections each process opens to Postgres. |
| `OLANVA_PLUGIN_INDEX` | none | The URL of a [plugin index](plugins.md#the-plugin-index). |
| `OLANVA_IMAGE` | `olanva:local` | The image to run. |

## Your own Postgres or S3

`deploy/compose.yaml` starts both and points Olanva at them. To use your own,
change these in that file:

| Setting | What it is |
| --- | --- |
| `DATABASE_URL` | A user that can create tables and roles, as `setup` does both. Tested on Postgres 18. |
| `OLANVA_DRAIN_MS` | How long a stopping process still takes requests, for a load balancer to notice. `0` by default. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | Any S3 compatible storage. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Its keys. `setup` creates the bucket if it isn't there. |
