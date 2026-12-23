# Umami, and what Olanva takes from it

Read 2026-12-23 from the source of Umami 3.5.1 (MIT), at
github.com/umami-software/umami. It was read and not run, and no code was copied.

Umami is web analytics you host yourself. It counts visits and events without
cookies. It doesn't join a person's visits to a sale weeks later, take ad costs
or send sales to ad tools. So it is a neighbour, and people will
compare the two on how easily a question gets answered.

## Taken

| Umami has                                               | Here                                                   | Behaviour    |
| ------------------------------------------------------- | ------------------------------------------------------ | ------------ |
| Bots left out, addresses to ignore                      | the same, and counted so they can be seen              | B315 to B317 |
| Any dates                                               | today, yesterday, months and any days up to a year     | B319         |
| Pages, countries, devices, links, sites                 | the same, each with orders and sales                   | B320         |
| Click a row to filter                                   | the same, sales included                               | B318         |
| Who is online                                           | people in the last five minutes                        | B321         |
| Annotations                                             | notes on the chart                                     | B322         |
| Share links                                             | a client's link, with ad spend hidden unless asked for | B323         |
| Retention                                               | do buyers come back                                    | B324         |
| Links                                                   | short links on the site's own address                  | B325         |
| Traffic by weekday and hour                             | the same, for orders too                               | B327         |
| MCP                                                     | the same, with a key that only reads the reports       | B326         |
| The tag counts pages by itself, in single page apps too | the same, by path, so a sort or filter is not a page   | B328         |

## Left out

- **Session replay and heatmaps.** They record what people do on a page. That is
  heavy to keep, hard to square with consent, and other tools do it well.
- **Page speed and errors.** For whoever builds the site.
- **Pixels.** An image that counts an email being opened. Mail apps open them by
  themselves, and the email tool already says who clicked.
- **Dashboards and boards people build.** Not a BI tool (`prd/product.md`).
- **Counting with no cookies and no consent.** Credit weeks later needs an id a
  person allowed.

## Later, maybe

- **The same days last year.** Worth it for a shop with seasons, once installs are
  a year old.
- **Google Search Console.** What people searched before they came. It needs a
  Google account to build against.
