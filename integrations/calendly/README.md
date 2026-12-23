# Calendly

Counts a booking made in a Calendly calendar on your site. Calendly tells the page that a booking was made and not by whom.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Calendly, bringing in

Counts each booking made on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |

**Setting it up**

1. Put your calendar on your site with Calendly's own embed code. A link that opens calendly.com can't be counted.
2. Calendly doesn't tell your site who booked, so ask for an email on the page too if you want to know.

## Its code

In [`src`](src): `index.ts` and `part.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
