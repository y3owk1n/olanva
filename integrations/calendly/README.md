# Calendly

Counts a booking made in a Calendly calendar on your site. Calendly tells the page that a booking was made and not by whom. The second source here hears that from Calendly itself, and the two are one lead.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Calendly

Counts each booking made on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |

**Setting it up**

1. Put your calendar on your site with Calendly's own embed code. A link that opens calendly.com can't be counted.
2. Calendly doesn't tell your site who booked. Connect Calendly, who booked too, and it does.

## Calendly, who booked, bringing in

Adds the name and email of each person who books, on your site or not.

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Token | Secret, kept encrypted. |
| Counts as | `Lead Created` unless changed. |

**Setting it up**

1. In Calendly, open Integrations and apps, then API and webhooks. Under Personal access tokens, make one and copy it. Calendly is told where to send bookings by itself.
2. With Calendly connected too, a booking made on your site is the same lead, with the visit that brought it. Pick the same event for both.
3. Olanva's address has to be on the internet, with https.

## Its code

In [`src`](src): `index.ts`, `part.ts`, and `people.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
