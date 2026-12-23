# Typeform

Counts a Typeform sent on your site. Typeform tells the page that a form was sent and not what was answered.

> **How far it's tested:** Built from Typeform's open source embed and docs, and not tried on a live form yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Typeform, bringing in

Counts each form sent on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |
| Only this form | Optional. Its id, the letters after /to/ in its link. Leave it out to count every form. |

**Setting it up**

1. Put your form on your site with Typeform's own embed code. A link that opens typeform.com can't be counted.
2. Typeform doesn't tell your site what was answered, so you see that a form was sent and not by whom.

## Its code

In [`src`](src): `index.ts` and `part.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
