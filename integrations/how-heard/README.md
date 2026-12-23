# How did you hear about us?

Asks one question, once for each browser, right after someone buys. Clicks miss podcasts, creators and friends. The answers stand beside what the clicks say and change no credit.

Use the card as it is, or draw your own by `olanva.plugin("how-heard", ...)`. The card is built on the same functions. See [Connect your site](../../docs/connect-your-site.md#how-they-heard-about-you).

> **How far it's tested:** Tested in Chrome, Firefox and Safari's engines.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## How did you hear about us?, bringing in

Asks buyers right after they buy, to set beside what their clicks say.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Ask after | `Order Completed` unless changed. |
| Or on this page | Optional. Part of the address of your thank you page, such as /thank-you, for when your site doesn't tell of the order itself. |
| Shown as | For a design of your own, give your developer the code on this page. The words below still come from here. `Olanva's card` unless changed. |
| Question | `How did you first hear about us?` unless changed. |
| Answers | One on each line, up to eight. They are shown in a new order each time, so the first isn't picked for being first. `Google, Instagram or Facebook, TikTok, YouTube, A friend, A podcast` unless changed. |
| Words for anything else | `Something else` unless changed. |
| Words for thank you | `Thank you!` unless changed. |
| Button colour | `#2f2428` unless changed. |
| Corner | Pick the one your chat button isn't in. `Bottom right` unless changed. |
| Light or dark | `Light` unless changed. |

**Setting it up**

1. A small card asks one question in the corner of the page, once. Buyers can close it.
2. Performance then shows what they said beside what their clicks say. Clicks miss podcasts, creators and friends.

## Its code

In [`src`](src): `index.ts` and `part.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
