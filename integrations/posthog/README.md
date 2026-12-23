# PostHog

Product analytics, from the server or the page, on PostHog's cloud or your own.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## PostHog

- **What it is:** Analytics.
- **Sends to:** `us.i.posthog.com` and `eu.i.posthog.com`.
- **Only about people who allow:** whatever you pick when you add it.
- **On your pages:** it can run there too, under the same event id, so nothing counts twice.
- **Oldest event it takes:** 365 days.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Personal API key | Secret, kept encrypted. Optional, for erasure. Starts with phx_, with the person write scope. |
| Host | https://eu.i.posthog.com for EU Cloud, or your own PostHog address. `https://us.i.posthog.com` unless changed. |
| Project API key | Starts with phc_. In PostHog under Project settings. |
| Group type | The PostHog group type that group calls set. `company` unless changed. |
| Project id | Optional, for erasure. The number in your PostHog project's address. |

## Its code

In [`src`](src): `index.ts` and `posthog/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
