# Consent banner

Asks visitors what they allow, for a site that has no banner yet. Olanva sends nothing until they answer, and other scripts on the site can be made to wait for the same answer.

- **Yes and no look the same**, stand side by side and take one click. Nothing is ticked beforehand. None of that is a setting.
- **People can change their mind** from a small button in the corner, or a link to `#cookie-choices` anywhere on your site.
- **It asks again** after 6 or 12 months, and when you add a choice under Consent. Safari forgets what a script keeps after 7 days without a visit, so it may ask there sooner.
- **Other scripts wait** when they are marked with `type="text/plain"` and `data-olanva-needs="marketing"`. One that isn't marked runs as before.

Use it as it is, or draw your own by `olanva.plugin("consent-banner", ...)`. The banner is built on the same functions. See [Connect your site](../../docs/connect-your-site.md#5-connect-consent).

It isn't a certified consent platform and doesn't speak IAB TCF, which a site that shows Google's ads to people in Europe needs. It asks everyone the same, wherever they are, and it isn't legal advice.

> **How far it's tested:** Tested in Chrome, Firefox and Safari's engines.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Consent banner

Asks visitors what they allow, when you have no banner yet.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Shown as | For a design of your own, give your developer the code on this page. The words below still come from here. `Olanva's banner` unless changed. |
| Heading | `Your choice on cookies` unless changed. |
| Message | `We'd like to count visits and show you ads that fit. It's up to you, and you can change it at any time.` unless changed. |
| Button to allow all | `Allow all` unless changed. |
| Button to refuse all | `Refuse all` unless changed. |
| Button to choose | `Choose` unless changed. |
| Button to keep a choice | `Keep my choice` unless changed. |
| Your privacy page | Optional. Its address, such as /privacy. Most laws ask for one. |
| Words for its link | `Privacy policy` unless changed. |
| Your own words for each choice | Optional, for another language or a choice you added. One on each line, as in marketing: Ads, so what you see fits you. Use necessary for the one that is always on. |
| Place | `Bottom left` unless changed. |
| Button colour | `#2f2428` unless changed. |
| Light or dark | `Light` unless changed. |
| Changing their mind | It has to be as easy as saying yes. A link to #cookie-choices anywhere on your site opens the choices, such as one at the foot of each page. `A small button in the corner` unless changed. |
| Ask again after | `6 months` unless changed. |

**Setting it up**

1. Use it only when your site has no banner. If it has one, pick that under Consent.
2. It holds back what goes through Olanva by itself. For any other script on your site, such as a chat or a video, ask your developer to mark it, as the page of this source shows.
3. Which words and choices the law asks for depends on where your visitors are. Check yours with someone who knows it.

## Its code

In [`src`](src): `index.ts` and `part.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
