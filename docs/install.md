# Install

This puts Olanva on one server with Docker, behind HTTPS.

> Olanva is in alpha. Read [Upgrades](operations.md#upgrade) before you rely
> on it.

## Before you start

- A Linux server with Docker and Compose.
- Two hostnames pointing at it, one for the console and one for the collector.
  These docs use `olanva.shop.example` and `collector.shop.example`.
- A reverse proxy that handles HTTPS. The example uses Caddy.

## 1. Get the code

There is no published image yet, so the server builds one.

```sh
git clone git@github.com:y3owk1n/olanva.git
cd olanva/deploy
cp .env.example .env
```

## 2. Fill in `.env`

```sh
openssl rand -base64 32   # OLANVA_SECRET_KEY
openssl rand -base64 32   # OLANVA_AUTH_SECRET
openssl rand -hex 24      # OLANVA_DB_PASSWORD
openssl rand -hex 10      # OLANVA_S3_ACCESS_KEY
openssl rand -hex 20      # OLANVA_S3_SECRET_KEY
```

Use hex for the database password. It goes into a URL, and base64 can hold
characters that break one.

Then set where people and sites reach it, and keep the ports on this machine so
only your proxy can use them:

```sh
OLANVA_PUBLIC_URL=https://olanva.shop.example
OLANVA_COLLECTOR_URL=https://collector.shop.example
OLANVA_API_PORT=127.0.0.1:8081
OLANVA_INGEST_PORT=127.0.0.1:8080
```

Docker opens ports past most firewalls, so the `127.0.0.1` matters.

**Keep a copy of `OLANVA_SECRET_KEY` somewhere else.** It encrypts the keys you save
for your tools. Without it, every one has to be pasted in again.

Every other setting is in [Configuration](configuration.md).

## 3. Start it

```sh
docker compose up -d --build
docker compose ps
```

`setup` runs first, prepares the database and exits. `ingest`, `api`, `worker`,
`postgres` and `rustfs` keep running.

## 4. Put HTTPS in front

With Caddy, which gets the certificates itself:

```
olanva.shop.example {
  reverse_proxy 127.0.0.1:8081
}

collector.shop.example {
  reverse_proxy 127.0.0.1:8080
}
```

## 5. Create the first admin

```sh
docker compose run --rm setup cli admin create --email you@shop.example
```

It prints a password once. Sign in at your console's address, then change it
from the account menu. Only someone on the server can do this, so a stranger who
finds the console first can't claim it.

## 6. Make a workspace

Choose **New workspace** on the first page. Use one for each brand or shop. Add
people under Settings, or connect [your company's sign-in](accounts.md).

Next, [connect your site](connect-your-site.md).
