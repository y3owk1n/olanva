# Install

This puts Olanva on one server, behind HTTPS, with one command.

> Olanva is in alpha. Read [Upgrades](operations.md#upgrade) before you rely
> on it.

## Before you start

- A Linux server with [Docker](https://docs.docker.com/engine/install/) and its Compose
  plugin, and ports 80 and 443 open.
- An address whose DNS points at it, such as `olanva.shop.example`.

## Install it

```sh
git clone https://github.com/y3owk1n/olanva.git
olanva/deploy/install.sh olanva.shop.example --email you@shop.example
```

It makes the passwords and keys, builds and starts everything, gets the certificate, and
prints your password once. The first build takes several minutes, as there is no published
image yet. Then open the address, sign in and change the password from the account menu.

**Keep a copy of `deploy/.env` somewhere else.** Its `OLANVA_SECRET_KEY` encrypts the
keys you save for your tools. Without it, every one has to be pasted in again.

Running it again is safe. It keeps the settings and brings what runs up to the code there.

### Try it on your own machine

```sh
olanva/deploy/install.sh localhost --email you@shop.example
```

It opens at `http://localhost:8081`, with no certificate and nothing on ports 80 or 443.

### With a proxy of your own

Add `--own-proxy`, and point your proxy at the two parts, which listen on this machine
only. In Caddy:

```
olanva.shop.example {
  @collector path /v1/* /l/*
  reverse_proxy @collector 127.0.0.1:8080
  reverse_proxy 127.0.0.1:8081
}
```

To give the collector an address of its own, set `OLANVA_COLLECTOR_URL` to it in
`deploy/.env`. With the proxy here, add it to `OLANVA_HOSTS` too, after a comma and a space.
A subdomain a site sends to goes there as well.

Every other setting is in [Configuration](configuration.md). After a change, run
`docker compose up -d` in `deploy/`.

## Make a workspace

Choose **New workspace** on the first page. Use one for each brand or shop. Add
people under Settings, or connect [your company's sign-in](accounts.md).

Next, [connect your site](connect-your-site.md).

## Another admin

```sh
cd olanva/deploy
docker compose run --rm setup cli admin create --email them@shop.example
```

Only someone on the server can do this, so a stranger who finds the console first can't
claim it.
