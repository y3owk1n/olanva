# Product Marketing Context

**Document version:** v4
**Last updated:** 2026-12-24

Agreed with the owner: the category, the one-liner and agencies first (D41).
Everything marked _guess_ is ours, and no customer has confirmed it yet.

## Product Overview

**One-liner:** Open source marketing attribution that also feeds your ad tools.

**Headline:** Know which marketing made the sale. Even weeks later.

**What it does:** Follows people from the first click to the money, online, by
phone or at the front desk. Shows which campaign brought each sale and what the
ads gave back. Then tells the ad tools, so they can look for more buyers like
them.

**Product category:** Marketing attribution. Not a CDP, server-side tracking or
web analytics.

**Product type:** Open source software you run on your own server. Apache-2.0.

**Business model:** None yet. Free, and no hosted version.

**Stage:** Alpha, first released as 0.1.0. No connection tried on a live account.

## Say it in this order

1. **The ad that brought them gets the credit**, even when the sale closes weeks
   later or off the site. Never "the ad that started it", as credit goes to the
   last visit unless someone picks the first.
2. **Your ad tools learn from real sales**, not only form fills.
3. **Your customer data stays yours.**

Plugins, warehouses, consent signals and deduplication are for the docs. They
answer a question. They don't start a conversation.

## Target Audience

**First: small agencies** that run ads for several clients and have someone
technical. One install holds every client, each in a workspace of its own.

**Then:** teams with an ad budget that sell online, through leads, or both, and
have an engineer for an afternoon. To people or to companies.

**Decision-makers:** The agency's owner or head of performance. In a company,
whoever answers for the ad budget.

**Primary use case:** Finding out which campaigns make money, when the sale
happens somewhere the ad platform can't see.

**Jobs to be done:**

- Decide where next month's budget goes, and defend it.
- Get ad platforms to look for buyers, not form fillers.
- Show a client what their money brought.

## Personas

| Persona              | Cares about                        | Challenge                              | Value we promise                           |
| -------------------- | ---------------------------------- | -------------------------------------- | ------------------------------------------ |
| Agency lead          | Keeping clients by proving results | Every platform claims the same sale    | One honest number a client, from one place |
| Performance marketer | Return on each campaign            | Sales close in a CRM, a shop or a call | The sale tied back to the click            |
| Whoever installs it  | Not owning it for ever             | Each new tool is another ticket        | Install once, and marketing does the rest  |

## Problems & Pain Points

**Core problem:** Nobody can say which marketing made the sale.

**Why alternatives fall short:**

- Ad platforms mark their own homework.
- GA4 stops where the website does.
- Attribution tools are hosted, and built mostly around online shops.
- A spreadsheet is out of date by the time it is done.

**What it costs them:** Budget goes to the ad that claims loudest. _(guess)_

**Emotional tension:** Being asked "is it working?" and not being sure. _(guess)_

## Competitive Landscape

**Direct:** Triple Whale, Northbeam, Hyros. They have more attribution models, and
real customers. They are closed, hosted and paid.

**Open source:** Virling. Revenue by channel, on your own server. Young.
It names no ad costs, no CRM or offline sales, and nothing sent back to ad tools. Its
install is one file, where ours is one command and Docker. Never say Olanva is the only
open source one.

**Leads:** Ruler, WhatConverts, CallRail. They track phone calls and record them, which
Olanva doesn't. It has the list of leads to mark, bookings, forms and WhatsApp. Hosted and paid.

**Secondary:** Stape, Elevar, server-side GTM. They get events to ad tools, and
don't say what made the sale.

**Indirect:** Each ad platform's own report, GA4 and a spreadsheet.

Check a competitor's own page before saying anything about it in public.

## Differentiation

- Follows a sale past the website: leads your team closes, stores and phones.
- Ties a WhatsApp chat to the ad behind it. No attribution tool we read says it does.
- Says what was left after the goods and the ads, and which campaigns brought new buyers.
- Sends the sale back to the ad tools, and shows whether it arrived.
- Works for people and companies, online and through leads.
- Open source, on your server. No vendor sees your customers.
- Says what it doesn't know, such as an ad that can't be followed.

## Objections

| Objection                       | Response                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| "I can't install that."         | True for a marketer alone. It takes someone with a server and one command, once.                  |
| "Only first and last visit?"    | Yes. It credits what it can prove, and counts who else helped. It never splits a sale by a guess. |
| "Is it ready?"                  | Not to rely on. Run it beside what you have, and compare.                                         |
| "It won't match Meta's number." | It won't. Meta counts views too, over its own days.                                               |

**Anti-persona:** Anyone who wants a hosted tool today, modelled attribution, a
place to send email from, or a pipeline to fill a warehouse.

## Switching Dynamics

All _guess_, to be tested in the first conversations.

**Push:** Platform numbers that add up to more sales than there were.
**Pull:** Seeing one real sale traced back to its ad.
**Habit:** The monthly spreadsheet, and trust in the platform's own report.
**Anxiety:** Breaking the tracking they have.

## Customer Language

**How they describe the problem:** None collected yet. Write down exact words from
the first five conversations here.

**Words to use:** sale, ad, campaign, what brought them, gave back, people, lead,
customer.

**Words to avoid:** CDP, customer data platform, identity resolution, event
pipeline, activation, omnichannel, 360, single source of truth. Also "accurate"
and "every sale", as neither is true of any tracking.

## Brand Values

Proposed from what the product already refuses. The owner hasn't confirmed them.

**1. We say what we don't know.**
A sale with no rate, or an ad we can't follow, is shown as that.
_Costs us:_ Our numbers look smaller than an ad platform's.

**2. No means no.**
A visitor who refused is not sent anywhere, by any path.
_Costs us:_ Conversions other tools would have counted.

**3. Your customers are yours.**
It runs on your server, and we see none of it.
_Costs us:_ An easy sign-up, and any idea of how people use it.

**Where each one is enforced:**

1. Behaviours B257 and B265.
2. "No consent workarounds" in `prd/product.md`.
3. Self-hosted only (D36).

## Brand Voice

`docs/brand.md`, under Voice. Plain, warm and short.

## Proof Points

**Customers and results:** None. Don't imply any.

**What can be shown today:** The swimming school demo. Arrive from an ad, ask for
a free lesson, close the sale at the desk, and see the ad credited.

## Goals

**Now:** Five conversations with marketers or agencies, and one live ad account.

**The test of this positioning:** Show the one-liner and ask, "What would you
compare this to?" An attribution tool or GA4 means it works. A CDP or a tag
manager means it doesn't.

## Learnings

| Date | Learning | Evidence | Applies to | Status |
| ---- | -------- | -------- | ---------- | ------ |

## Changelog

- v4 (2026-12-24): The stage is a first release, 0.1.0.
- v3 (2026-12-23): Differentiation, competitors and objections follow what was built from the comparison: marked leads, forms, WhatsApp, profit, new buyers, who helped, ChatGPT Ads and a one command install.
- v2 (2026-12-23): Added Virling and the lead tools to the competitors, after reading their pages. Olanva is not the only open source one.
- v1 (2026-12-22): Moved from "customer data platform" to "marketing attribution that also feeds your ad tools", with small agencies first. Judgement and desk research, no interviews.
