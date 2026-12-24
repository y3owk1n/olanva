# Changelog

## [0.2.1](https://github.com/y3owk1n/olanva/compare/v0.2.0...v0.2.1) (2026-12-24)


### Features

* **server:** give out the server library ([31a7d8c](https://github.com/y3owk1n/olanva/commit/31a7d8c66db046a351db24dfbb5b3dacd72ccd33))


### Bug Fixes

* **install:** accept a pasted address ([c986f40](https://github.com/y3owk1n/olanva/commit/c986f40362154540241b80b01a7d6a3306208bcc))
* **install:** wait for a starting database ([3244953](https://github.com/y3owk1n/olanva/commit/32449537630c8f1a09b62d4a32a18aa957a41f65))

## [0.2.0](https://github.com/y3owk1n/olanva/compare/v0.1.0...v0.2.0) (2026-12-24)


Installing and upgrading are simpler and safer. There is no script any more, only one Compose file.

### Upgrade from 0.1.0

`install.sh` is gone. [Back up](https://github.com/y3owk1n/olanva/blob/main/docs/operations.md#back-up) `deploy/.env` and Postgres
first, then in your clone:

```sh
git fetch --tags && git checkout v0.2.0
cd deploy
docker compose run --rm setup && docker compose up -d
```

Your settings, accounts and saved keys stay. The database restarts this once, so collecting pauses for a little
longer than usual.

### What changed

* **Install from one Compose file.** Olanva makes its own passwords and keys on the first start, and
  keeps them. See [Install](https://github.com/y3owk1n/olanva/blob/main/docs/install.md).
* **Make the first account in the browser**, from a link in the server's logs.
* **Upgrades keep collecting while the database changes.** When a change can't be made, nothing is changed and the
  version you have goes on. See [Upgrade](https://github.com/y3owk1n/olanva/blob/main/docs/operations.md#upgrade).
* **An older version refuses a newer database**, and says so.
* **What's new** in the account menu tells your marketers what changed for them.

## 0.1.0 (2026-12-23)

The first release. Olanva is in alpha, so back up before you upgrade, and run it beside what you have.
No connection has been tried on a live account yet.

### What it does

* **Which marketing made the sale.** Sales, leads and profit by campaign, ad and landing page, with the
  ad costs beside them. A deal closed weeks later or a sale in a store still counts for the ad that brought it.
* **Your ad tools learn from real sales.** Orders, good leads and closed deals go back to Google, Meta,
  TikTok, LinkedIn and more, once each, and you see what arrived.
* **39 tools built in.** Ad platforms, shops, CRMs, forms, bookings, WhatsApp, email tools and warehouses.
  Add another as a plugin, or make one with no code.
* **One install for every client.** A workspace each, with roles, approvals, two-step and company sign-in.
* **Consent and erasure.** A tool gets only the visitors who allowed it, and one request erases a person.
* **One command to install**, on your own server or your own machine. See
  [Install](https://github.com/y3owk1n/olanva/blob/main/docs/install.md).

### Since the code went public

* Install from published images, with nothing to build
* Uploads refuse amounts and dates that are far too long
* Goals say when you are slightly over
* The website tag leaves the page's own objects as they were
