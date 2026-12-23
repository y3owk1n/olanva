# Attribution tools, and what Olanva lacks beside them

Read 2026-12-23 from each tool's own pages, unless it says otherwise. Triple Whale's site
refused to be read, so what is here of it comes from search summaries of its help centre. No
tool was used, and pages that sell something say what flatters it.

## Who is out there

| Group           | Tools                                         | What they are to us                                              |
| --------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| Shops           | Triple Whale, Northbeam, Polar, ThoughtMetric | Hosted. More models, creatives, profit and value over time       |
| Leads           | Ruler, WhatConverts, CallRail                 | Hosted. Calls, forms and a list of leads to mark                 |
| Direct response | Hyros, Cometly, SegMetrics, Wicked Reports    | Hosted. Sales sent back, a browser extension in the ads managers |
| Surveys         | Fairing                                       | Asks buyers how they heard, after checkout                       |
| Agency reports  | AgencyAnalytics, Whatagraph                   | Reports in the agency's own name. No tracking of their own       |
| Open source     | Virling (AGPL-3.0)                            | The nearest. Revenue by channel, on your own server              |

**Virling** joins a visit to the payment after it, from Stripe, Shopify and others, with first
and last visit, client links, weekly emails, short links and an assistant. It is one file to
run, with no database beside it. It began in October 2026 and had 2 stars. It names no
ad costs, no CRM or offline sales, and nothing sent back to ad tools, which is where Olanva is
ahead. It is far easier to install. OpenAttribution is for mobile apps and still being made.
PostHog has ad costs in a beta that shows the platform's own return.

Prices, a month: ThoughtMetric from $99, SegMetrics $57 to $397, Ruler from £199, Wicked
Reports from $499, WhatConverts $500 and up for an agency. Northbeam, Hyros and Cometly give none
or one on request.

## Where Olanva already stands level or ahead

Sales sent back to ad tools with proof they arrived, CRM stages and offline sales, consent, one
person across domains, assistants, alerts, goals, page tests, currencies, groups of clients. Google's
move of offline conversions to the Data Manager API in June 2026 is done here already.

## Gaps worth closing, in order

All are built as of 2026-12-23 but 7, an agency's own name and logo, which the owner chose to leave
out. 8 is built from the docs and has not met a real ChatGPT Ads account. Jotform was left out of 2, as
nothing says what its forms post. 10 still builds on the server, as no image is published.

| #   | Gap                                                                                     | Who has it                                                | Why it matters                                                                                        | Needs an outside account |
| --- | --------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------ |
| 1   | A list of leads to mark as good, not a fit or won, with a value                         | WhatConverts, and CallRail scores them                    | A clinic or a contractor has no CRM. Without a mark, the ad tools learn from form fills, good and bad | No                       |
| 2   | Bookings and forms from Calendly, HubSpot, Typeform and Tally caught by themselves      | Ruler, WhatConverts, SegMetrics, Hyros name some          | Many leads come through one, and today each needs a developer                                         | No                       |
| 3   | WhatsApp chats tied to the visit, by a short code in the first message                  | No attribution tool read. Some WhatsApp tools do          | How much of Asia and Latin America buys. A place to be first                                          | No                       |
| 4   | What buyers say brought them, beside what their clicks say                              | Fairing, ThoughtMetric, Triple Whale. CallRail from calls | Clicks miss podcasts, creators and friends. Asked, not guessed, so it fits our rule                   | No                       |
| 5   | Profit after ads, from a margin or the cost of each product                             | Northbeam, Polar, ThoughtMetric                           | A return of 3 can still lose money                                                                    | No                       |
| 6   | New customers and their cost by campaign, and what each channel's buyers go on to spend | Wicked Reports, Polar, ThoughtMetric, SegMetrics, Virling | Ads are for finding new people. Olanva splits first and later orders only in total                    | No                       |
| 7   | An agency's own name and logo on client links and emails                                | WhatConverts, AgencyAnalytics, SegMetrics, Virling        | Agencies are who we speak to first                                                                    | No                       |
| 8   | ChatGPT Ads as a place to send sales                                                    | walkerOS                                                  | Its pixel and Conversions API opened to all in May 2026                                               | To test, yes             |
| 9   | Who else helped                                                                         | Six of the tools share credit by a model                  | Not a model: how many buyers a channel also touched before another got the credit                     | No                       |
| 10  | An install that takes one command                                                       | Virling                                                   | Ours needs Docker, two addresses, a proxy and a build on the server                                   | No                       |

What the browser hears for gap 2, from each vendor's docs. Calendly posts
`calendly.event_scheduled` with two addresses and no email, and not from a plain iframe. HubSpot's old
forms post `hsFormCallback` with what was typed, and its new ones raise
`hs-form-event:on-submission:success`. Typeform calls `onSubmit` with an id only. Tally posts
`Tally.FormSubmitted` as text, with the answers. Jotform and Cal.com weren't confirmed.

## Left out

- **Shared credit by a model.** The rule stands (`product.md`, No made-up credit). Gap 9 answers
  the same question with a count.
- **Credit for ads seen and not clicked.** Only the platform knows, and it is marking its own work.
- **Media mix models.** They need years of data and someone to read them.
- **Phone numbers that change for each visitor.** A phone company's business. A call tracking
  tool can send its calls here by webhook.
- **How you compare with others.** It takes everyone's numbers in one place, which self-hosting
  is there to avoid.

## Later, maybe

- **Ad pictures beside their sales.** Needs a live ad account to build against.
- **A browser extension inside the ads managers.** Hyros and SegMetrics have one. It breaks whenever
  those pages change.
- **A test that switches ads off in some regions.** Google's Meridian GeoX is open source and wants a
  data scientist. We keep only the country today.

## Sources

[Virling](https://github.com/virling/virling), its [releases](https://github.com/virling/virling/releases)
and [hosted prices](https://docs.virling.com/hosted).
[OpenAttribution](https://github.com/OpenAttribution/open-attribution).
[walkerOS releases](https://github.com/elbwalker/walkerOS/releases).
[PostHog marketing analytics](https://posthog.com/docs/web-analytics/marketing-analytics).
Northbeam [models](https://docs.northbeam.io/docs/attribution-models.md) and
[profit targets](https://docs.northbeam.io/docs/profitability-benchmarks).
[Polar](https://www.polaranalytics.com/business-intelligence).
ThoughtMetric [prices](https://thoughtmetric.io/pricing) and
[surveys](https://thoughtmetric.io/customer_surveys).
[Fairing](https://fairing.co/product/attribution-surveys).
Triple Whale's [Total Impact](https://kb.triplewhale.com/en/articles/7128379-the-total-impact-attribution-model), by search only.
[Ruler](https://www.ruleranalytics.com/pricing/).
WhatConverts [prices](https://www.whatconverts.com/pricing) and
[marking leads](https://www.whatconverts.com/features/lead-management/filter-leads/).
[CallRail](https://www.callrail.com/premium-conversation-intelligence).
[SegMetrics](https://segmetrics.io/pricing/). [Hyros](https://hyros.com/call-tracking).
[Cometly](https://www.cometly.com/pricing). [Wicked Reports](https://www.wickedreports.com/pricing).
[AgencyAnalytics](https://agencyanalytics.com/features/white-label).
[ChatGPT Ads](https://openai.com/index/new-ways-to-buy-chatgpt-ads/).
[Calendly](https://developer.calendly.com/api-docs/overview/embedding/notifying-the-parent-window),
[HubSpot](https://developers.hubspot.com/docs/api-reference/latest/marketing/forms/global-form-events.md),
[Typeform](https://www.typeform.com/developers/embed/callbacks/) and
[Tally](https://developers.tally.so/widgets/events.md) forms.
[Google offline conversions](https://support.google.com/google-ads/answer/2998031?hl=en).
WhatsApp codes, [respond.io](https://respond.io/help/capture-leads/how-to-attribute-whatsapp-conversations-to-non-meta-ads.md).
