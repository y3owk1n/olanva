# Install

This puts Olanva on one server, behind HTTPS, from one Compose file.

> Olanva is in alpha. Read [Upgrades](operations.md#upgrade) before you rely
> on it.

## Before you start

- A Linux server with [Docker](https://docs.docker.com/engine/install/) and its Compose
  plugin, and ports 80 and 443 open.
- An address whose DNS points at it, such as `olanva.shop.example`.
- Room. At rest it takes under 500 MB of memory, and 2.5 GB of disk before any events. See
  [how much it takes](operations.md#how-much-it-takes) after that. Intel, AMD and ARM all work.

## Install it

```sh
mkdir olanva && cd olanva
curl -fsSLO https://github.com/y3owk1n/olanva/releases/latest/download/compose.yaml
cat > .env <<'END'
OLANVA_PUBLIC_URL=https://olanva.shop.example
COMPOSE_PROFILES=https
END
docker compose up -d
```

It gets the certificate and makes its own passwords and keys. Then read where to begin:

```sh
docker compose logs setup
```

The link at the end makes the first account, which runs this Olanva. It works once, and only someone
who can read these logs has it, so a stranger who finds the address first can't claim it.

Something else happened? See [when it doesn't start](operations.md#when-it-doesnt-start).

**Keep a copy of its keys somewhere else.** They encrypt what you save for your tools. Without
them, every tool's key has to be pasted in again.

```sh
docker compose run --rm keys show
```

### Try it on your own machine

Leave the `.env` file out. It opens at `http://localhost:8081`, with no certificate and nothing on
ports 80 or 443. `docker compose down -v` removes it and **everything in it**.

To open that copy from another computer on your network, say where it is in `.env`, with this machine's
address in place of `192.168.1.5`:

```sh
OLANVA_PUBLIC_URL=http://192.168.1.5:8081
OLANVA_API_PORT=8081
OLANVA_COLLECTOR_URL=http://192.168.1.5:8080
OLANVA_INGEST_PORT=8080
```

That is for a look around. Without HTTPS, passwords cross the network unhidden, and on another computer the
Copy buttons and writing down a sale by hand don't work, as browsers keep what they need for HTTPS.

### With a proxy of your own

Leave `COMPOSE_PROFILES` out, and point your proxy at the two parts, which listen on this machine
only. In Caddy:

```
olanva.shop.example {
  @collector path /v1/* /l/*
  reverse_proxy @collector 127.0.0.1:8080
  reverse_proxy 127.0.0.1:8081
}
```

### An address for the collector

To give the collector an address of its own, set `OLANVA_COLLECTOR_URL` to it in `.env`. With the
proxy here, set `OLANVA_HOSTS` to every address it answers on, with a comma and a space between. A
subdomain a site sends to goes there as well.

### Your own changes

Every setting is in [Configuration](configuration.md). After a change, run `docker compose up -d`.
An upgrade replaces `compose.yaml`, so what you change of it goes in a `compose.override.yaml`
beside it, which Compose reads too.

## Make a workspace

Choose **New workspace** on the first page. Use one for each brand or shop. Add
people under Settings, or connect [your company's sign-in](accounts.md).

Next, [connect your site](connect-your-site.md).

## Another admin

Make their account under Accounts, then make them an admin there. When no admin can sign in, make
one on the server:

```sh
docker compose run --rm setup cli admin create --email them@shop.example
```
