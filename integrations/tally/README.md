# Tally

Counts a Tally form sent on your site. An email or a phone in the answers says who it was, only for visitors who allow it. No other answer is read.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Tally, bringing in

Counts each form sent on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |
| Only this form | Optional. Its id, the letters after /r/ in its link. Leave it out to count every form. |

**Setting it up**

1. Put your form on your site with Tally's own embed code. A link that opens tally.so can't be counted.
2. An email or phone answer says who it was, for visitors who allow it.

## Its code

In [`src`](src): `index.ts` and `part.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
