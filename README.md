<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo.svg" alt="Olanva" width="72">
</picture>

# Olanva

[![Checks](https://github.com/y3owk1n/olanva/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/y3owk1n/olanva/actions/workflows/check.yml)
[![Release](https://img.shields.io/github/v/release/y3owk1n/olanva)](https://github.com/y3owk1n/olanva/releases)
[![Licence](https://img.shields.io/github/license/y3owk1n/olanva)](LICENSE)

**Know which marketing made the sale. Even weeks later.**

Olanva is open source marketing attribution that also feeds your ad tools. It
follows people from the first click to the money, online, by phone or at the
front desk. Then it tells your ad tools, so they can look for more buyers like
them. It runs on your own server.

> [!WARNING]
> **Olanva is in alpha.** Expect bugs and breaking changes, including to the
> API, the config and the plugin contract. Versions start with 0
> until that settles. Back up before every upgrade, and don't make it the
> only place a conversion is recorded.

![Performance, with sales, what moved them and what brought them](docs/images/performance.png)

## What it does

### The ad that brought them gets the credit

- **What your ads gave back.** Costs from Google, Meta, LinkedIn, TikTok and ChatGPT by
  themselves, from any other tool's export, or written down, next to the orders
  or leads each campaign brought.
- **What was left after them.** Say what you keep of each sale, and see which campaigns
  made money, which lost it, and what a new buyer cost.
- **Weeks later, too.** A lead that your team closes next month still counts for
  the ad that brought them.
- **Off your site, too.** Upload what a store or a phone sold, or write one down,
  and see which ads came before it.
- **Bookings, forms and chats.** Calendly, Cal.com, Typeform, Tally and HubSpot forms
  count by themselves. A WhatsApp chat is tied to its ad, by a short code or by
  WhatsApp Business.
- **What buyers say, too.** Ask how they heard about you, and read it beside what their
  clicks say. Clicks miss a podcast or a friend.
- **Your numbers, in plain words.** Sales, visitors and what brought them, next to
  the week before, with the reason they moved. A summary comes to email, Slack or
  Discord each week.
- **Goals, and a nudge.** Say what you want of the month and see where it is heading.
  Be told when sales fall, or when an ad spends and brings nothing.
- **Links that count.** Tag a link for a post, an ad or a poster, make it short,
  and see what it brought. A printed QR code can open another page later.
- **Click to look closer.** Pick a country, a landing page, a device or an ad, and
  every number is of just that. For any days you like.
- **Every site, one customer.** An ad opens a landing page, the sale is on your shop,
  even on another domain, and the ad still gets the credit. See what each page brought.
- **Which page sells more?** Put two behind one link. Olanva says when one is truly
  better, and one tap sends everyone there.
- **Do they come back?** See what first orders brought, how many buyers return, and which
  channel brings the ones who go on to spend most.
- **Who else helped.** See the channels that had a part in a sale and got no credit for it.
  A count, and never a guess at whose share it was.
- **A link for your client.** They see the numbers live, with no account. Never who
  your customers are.
- **Ask your AI assistant.** Connect Claude or another one. It reads the reports and
  can do nothing else.

![Journeys, from each channel to a purchase, with where most people leave](docs/images/journeys.png)

### Your ad tools learn from real sales

- **One sale, every tool.** `Order Completed` becomes Meta's `Purchase`, GA4's
  `purchase` and a row in your warehouse, with the same id on every copy so
  nothing is counted twice.
- **No CRM? Mark your leads.** Good, won or not a fit, with a tap. Ad tools then look for
  more like the good ones, and not for more form fills.
- **Closed deals and store sales go back** to the ad tools that take them, as what
  they were.
- **A pixel for each site.** Give a tool only the sites or sources it should hear from.
- **See that it got there.** Every event against every tool, with how many
  arrived, and why the rest didn't.
- **Audiences that keep themselves up to date.** Turn the people who left a cart,
  or your best customers, into a list your ad and email tools always have.
- **No ticket, no deploy.** A marketer connects a tool, previews it on real
  events, sends a test and publishes. Every publish can be rolled back.

### Your customer data stays yours

- **It lives in your own database**, not ours. There is no account to make with us.
- **One person, once.** Visits, emails and accounts become one person when the
  evidence is solid. You can join two, or take one apart.
- **Yes means yes.** A tool only gets the visitors who allowed it.
- **Gone means gone.** One request erases a person here, and asks every tool that
  offers deletion.

**It fits how you sell.** Online, or through leads your team closes, or both. To
people, to companies, or both. A clinic, a course and a software company each get
the words and numbers that fit, in their own currency.

## Is it for you?

It suits a team or an agency that runs ads, sells online or through leads, and has
someone who can put a container on a server. One install holds many brands or
clients, each apart.

It isn't an email tool, a consent platform or a report builder, and it works beside
the ones you have. Credit goes to the last visit that brought someone, or to
the first if you choose. It has no modelled attribution.

**Looking for a customer data platform?** That is what is underneath: event
collection, identity, consent, audiences and delivery to every tool. If you want
one to fill a warehouse with, look at [Jitsu](https://jitsu.com) or
[RudderStack](https://www.rudderstack.com) too.

## Tools

| Kind                                   | Tools                                                                                                                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ad platforms                           | ChatGPT Ads, Google Ads, LinkedIn, Meta, Microsoft Ads, Pinterest, Reddit, Snapchat, TikTok, and custom audiences for Google, Meta and TikTok                                                 |
| Analytics                              | Amplitude, Google Analytics 4, Mixpanel, PostHog                                                                                                                                              |
| Messaging                              | Braze, Brevo, Customer.io, Dittofeed, Klaviyo, Mailchimp                                                                                                                                      |
| Warehouses                             | BigQuery, ClickHouse, Postgres, Snowflake                                                                                                                                                     |
| CRM and other                          | HubSpot, WhatsApp ad results, any webhook                                                                                                                                                     |
| Ad costs                               | ChatGPT Ads, Google Ads, LinkedIn, Meta, Pinterest, Snapchat, TikTok, and any export                                                                                                          |
| Sources                                | Your site, your server, CallRail, GoHighLevel, HubSpot, Pipedrive, Salesforce, Shopify, Stripe, WhatsApp Business, WooCommerce, the lead forms in Google and Meta ads, any webhook, CSV files |
| Bookings, forms and chats on your site | Calendly, Cal.com, HubSpot forms, Tally, Typeform, WhatsApp, WordPress forms, a consent banner, and asking buyers how they heard                                                              |

Missing one? [Make it yourself](docs/plugins.md) with no code, from the example in
its docs, or add a plugin.

![The tools page](docs/images/tools.png)

## Try it

You need Docker with Compose. This starts a copy on your own machine.

```sh
mkdir olanva && cd olanva
curl -fsSLO https://github.com/y3owk1n/olanva/releases/latest/download/compose.yaml
docker compose up -d
docker compose logs setup
```

Open the link at the end, make your account and create a workspace. The checklist on its
home page takes you from there.

It starts empty. To look around with two months of made-up customers, ads and sales in it, run it
[from source](CONTRIBUTING.md) with `pnpm demos`.

On a server it takes two lines more, and comes with HTTPS. See [Install](docs/install.md).

## Documentation

|                                                |                                                                    |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| [Install](docs/install.md)                     | Put it on a server, behind HTTPS                                   |
| [Connect your site](docs/connect-your-site.md) | The tag, your own path, server events and consent                  |
| [Configuration](docs/configuration.md)         | Every setting                                                      |
| [Accounts](docs/accounts.md)                   | Who gets in, two-step and company sign-in, and the security log    |
| [Operations](docs/operations.md)               | Upgrades, backups, scaling, and what to do when something is wrong |
| [Plugins](docs/plugins.md)                     | Add a tool, or write one                                           |
| [Setups](docs/setups.md)                       | Start one client from another                                      |
| [Command line](docs/cli.md)                    | The `olanva` command                                               |
| [Brand](docs/brand.md)                         | How it looks and sounds, for anyone changing a screen              |
| [Contributing](CONTRIBUTING.md)                | Run it from source and send a first change                         |
| [Development](docs/development.md)             | How the code is laid out, all the tests, and measuring its speed   |
| [Security](SECURITY.md)                        | Report a problem in private                                        |

Not in there? [Ask a question](https://github.com/y3owk1n/olanva/issues/new?template=question.yml).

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

- **No connection has been tried on a live account.** Each is built from the
  tool's own docs and tested against a stand-in. Use the test on a tool's page
  first, and keep the pixel you have.
- **No hosted version.** You need a server of your own.
- **No mobile apps.** It covers websites, servers and the tools you connect.
- **Credit goes to one visit**, the last or the first. None is shared between
  several.
- **Nothing on npm.** Your Olanva gives out its
  [server library](docs/connect-your-site.md#in-javascript) and its plugin kit by itself.

## Licence

Apache-2.0. See [LICENSE](LICENSE).

Names and logos of other products belong to their owners, and are shown only to
say which tool is which.
