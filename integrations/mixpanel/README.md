# Mixpanel

Product analytics, from the server or the page.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Mixpanel

- **What it is:** Analytics.
- **Sends to:** `api.mixpanel.com`, `api-eu.mixpanel.com`, and `api-in.mixpanel.com`.
- **Only about people who allow:** whatever you pick when you add it.
- **On your pages:** it can run there too, under the same event id, so nothing counts twice.
- **Oldest event it takes:** 5 years.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| GDPR API token | Secret, kept encrypted. Optional. An OAuth token for Mixpanel's GDPR API, so an erasure here deletes the person in Mixpanel too. |
| Host | https://api-eu.mixpanel.com or https://api-in.mixpanel.com for EU or India projects. `https://api.mixpanel.com` unless changed. |
| Project token | In Mixpanel under Project settings. |
| Page view event | The event name page views arrive as. `$mp_web_page_view` unless changed. |

## Its code

In [`src`](src): `index.ts` and `mixpanel/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
