# Typeform

Counts a Typeform sent on your site. Typeform tells the page that a form was sent and not by whom. The second source here hears that from Typeform itself, and the two are one lead.

> **How far it's tested:** Built from Typeform's open source embed and docs, and not tried on a live form yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Typeform

Counts each form sent on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |
| Only this form | Optional. Its id, the letters after /to/ in its link. Leave it out to count every form. |

**Setting it up**

1. Put your form on your site with Typeform's own embed code. A link that opens typeform.com can't be counted.
2. Typeform doesn't tell your site who sent it. Connect Typeform, who answered too, and it does.

## Typeform, who answered, bringing in

Adds the email and phone of each person who sends a form, on your site or not.

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Signing secret | Secret, kept encrypted. |
| Counts as | `Lead Created` unless changed. |
| Only this form | Optional. Its id, the letters after /to/ in its link. |

**Setting it up**

1. Make up a secret, any long word. You type the same one in both places.
2. Connect here first. The next page shows this source's address.
3. In Typeform, open your form, then Connect, Webhooks, and add one with that address. Edit it to type the secret, and turn it on. Each form needs its own.
4. Only an email or a phone question says who it was. Other answers aren't kept.
5. With Typeform connected too, a form sent on your site is the same lead, with the visit that brought it. Pick the same event for both.

## Its code

In [`src`](src): `index.ts`, `part.ts`, and `people.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
