# Cal.com

Counts a booking made in a Cal.com calendar on your site. Cal.com doesn't tell the page who booked, and its booking title names people, so neither is taken. Works with your own Cal.com too.

> **How far it's tested:** Built from Cal.com's open source embed, and not tried on a live calendar yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Cal.com, bringing in

Counts each booking made on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |
| Your own Cal.com address | Only if you run Cal.com yourself, such as cal.yourcompany.com. Optional. |

**Setting it up**

1. Put your calendar on your site with Cal.com's own embed code. A link that opens cal.com can't be counted.
2. Cal.com doesn't tell your site who booked, so ask for an email on the page too if you want to know.

## Its code

In [`src`](src): `index.ts` and `part.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
