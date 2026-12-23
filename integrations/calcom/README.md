# Cal.com

Counts a booking made in a Cal.com calendar on your site. Cal.com doesn't tell the page who booked. The second source here hears that from Cal.com itself, and the two are one lead. Works with your own Cal.com too.

> **How far it's tested:** Built from Cal.com's open source embed, and not tried on a live calendar yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Cal.com

Counts each booking made on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |
| Your own Cal.com address | Only if you run Cal.com yourself, such as cal.yourcompany.com. Optional. |

**Setting it up**

1. Put your calendar on your site with Cal.com's own embed code. A link that opens cal.com can't be counted.
2. Cal.com doesn't tell your site who booked. Connect Cal.com, who booked too, and it does.

## Cal.com, who booked, bringing in

Adds the name and email of each person who books, on your site or not.

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Signing secret | Secret, kept encrypted. |
| Counts as | `Lead Created` unless changed. |

**Setting it up**

1. Make up a secret, any long word. You type the same one in both places.
2. Connect here first. The next page shows this source's address.
3. In Cal.com, open Settings, Developer, Webhooks, and add one with that address and the secret. Leave Booking created on, and the payload as it is.
4. With Cal.com connected too, a booking made on your site is the same lead, with the visit that brought it. Pick the same event for both.

## Its code

In [`src`](src): `index.ts`, `part.ts`, and `people.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
