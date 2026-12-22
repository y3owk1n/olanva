<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo.svg" alt="Olanva" width="72">
</picture>

# Olanva

An open source, self-hosted customer data platform built for marketers.
Collect an event once, on your own domain, and deliver it to every tool that
needs it, from the browser, the server or both, with consent attached.

> [!WARNING]
> **Olanva is in alpha.** Expect bugs and breaking changes, including to the
> API, the config and the plugin contract. There are no releases yet, so you
> build it from source. Back up before every upgrade, and don't make it the
> only place a conversion is recorded.

![Performance, with sales, what moved them and what brought them](docs/images/performance.png)

## What it does

- **Your numbers, in plain words.** Sales, visitors and what brought them, next to
  the week before, with the reason they moved. A summary comes to email, Slack or
  Discord each week.
- **Where people leave.** See the way from each channel to a purchase, and turn
  the people who stopped into an audience in one click.
- **What your ads gave back.** Costs from Google, Meta, LinkedIn and TikTok by
  themselves, from any other tool's export, or written down, next to the
  orders, leads or deals each campaign brought.
- **See that it got there.** Every event against every tool, with how many
  arrived, why the rest didn't, and a switch for each.
- **Sales made off your site.** Upload what a store or a phone sold, or write one
  down, and see which ads started it. Ad tools learn of it as what it was.
- **Links that count.** Tag a link for a post, an ad or a poster, with its QR
  code, and see what it brought. Print or export any of it.
- **Paid in any currency, reported in yours.** Each sale at its own day's rate,
  and what has no rate is said, not hidden.
- **However you sell.** Online, or through leads your team closes, or both. To
  people, to companies, or both. A clinic, a course and a software company each
  get the words and numbers that fit. A sale your team closes weeks later still
  counts for the ad that started it.
- **One event, every tool.** `Order Completed` becomes Meta's `Purchase`, GA4's
  `purchase` and a row in your warehouse, with the same id on every copy so
  nothing is counted twice.
- **No ticket, no deploy.** A marketer connects a tool, previews it on real
  events, sends a test and publishes. Every publish is a version you can roll
  back.
- **Consent on every event.** A tool only gets the visitors who allowed its
  purposes.
- **Counts that add up.** For each event and tool you see what was sent, what
  the tool answered, and why anything was skipped.
- **Profiles and audiences you own.** They are built in your own Postgres, and
  synced to the ad and messaging tools you already use.
- **Erasure that reaches everything.** One request covers your profiles, the
  raw log and every tool that offers deletion.

![Journeys, from each channel to a purchase, with where most people leave](docs/images/journeys.png)

## Tools

| Kind | Tools |
| --- | --- |
| Ad platforms | Google Ads, LinkedIn, Meta, Microsoft Ads, Pinterest, Snapchat, TikTok, and custom audiences for Google, Meta and TikTok |
| Analytics | Amplitude, Google Analytics 4, Mixpanel, PostHog |
| Messaging | Braze, Brevo, Customer.io, Dittofeed, Klaviyo, Mailchimp |
| Warehouses | BigQuery, ClickHouse, Postgres, Snowflake |
| CRM and other | HubSpot, any webhook |
| Ad costs | Google Ads, Meta |
| Sources | Your site, your server, HubSpot, Pipedrive, Salesforce, Shopify, Stripe, WooCommerce, signed webhooks, CSV files |

Missing one? [Make it yourself](docs/plugins.md) with no code, from the example in
its docs, or add a plugin.

![The tools page](docs/images/tools.png)

## Try it

You need Docker with Compose. This starts a local copy.

```sh
git clone git@github.com:y3owk1n/olanva.git
cd olanva/deploy
cp .env.example .env    # set every value that isn't commented out
docker compose up -d --build
docker compose run --rm setup cli admin create --email you@example.com
```

For `OLANVA_PUBLIC_URL`, use `http://localhost:8081`. Sign in there with the
password the last command prints, and create a workspace. The checklist on its
home page takes you from there.

For a real server, follow [Install](docs/install.md).

## Documentation

| | |
| --- | --- |
| [Install](docs/install.md) | Put it on a server, behind HTTPS |
| [Connect your site](docs/connect-your-site.md) | The tag, your own path, server events and consent |
| [Configuration](docs/configuration.md) | Every setting |
| [Operations](docs/operations.md) | Upgrades, backups, scaling, and what to do when something is wrong |
| [Plugins](docs/plugins.md) | Add a tool, or write one |
| [Command line](docs/cli.md) | The `olanva` command |
| [Brand](docs/brand.md) | How it looks and sounds, for anyone changing a screen |
| [Contributing](CONTRIBUTING.md) | Run it from source, and how the code is laid out |
| [Security](SECURITY.md) | Report a problem in private |

## How it works

```mermaid
flowchart LR
  site[Your site] -->|/_e/ on your domain| ingest
  server[Your server] --> ingest
  apps[Shopify, Stripe, CRM] --> ingest
  ingest --> pg[(Postgres)]
  pg --> worker
  worker --> s3[(Raw log)]
  worker --> tools[Your tools]
  console[Console] --> api
  api --> pg
```

`ingest` collects events, `worker` builds profiles and delivers, and `api`
serves the console. They share one image and scale on their own.

## What isn't there yet

- No published image. You build it from this repo.
- Nothing on npm. That covers the server SDK, the command line and the plugin
  kit. [Plugins](docs/plugins.md#write-a-plugin) says what it means for
  writing one.
- No public plugin index. The list of built-ins and its format are in
  [`index/`](index/README.md), and each install chooses which index to read.
- Plugins with code are not sandboxed. One runs with full access to your data. A
  tool you make on the page has no code.

## Licence

Apache-2.0. See [LICENSE](LICENSE).

Names and logos of other products belong to their owners, and are shown only to
say which tool is which.
