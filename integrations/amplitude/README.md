# Amplitude

Product analytics. Sends what people do, with the ids that let Amplitude tell one person from another.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Amplitude

- **What it is:** Analytics.
- **Sends to:** `api2.amplitude.com` and `api.eu.amplitude.com`.
- **Only about people who allow:** whatever you pick when you add it.
- **Oldest event it takes:** 5 years.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| API key | Secret, kept encrypted. In Amplitude under Settings, then Projects, then your project's General tab. |
| Secret key | Secret, kept encrypted. Optional, for erasure. Beside the API key, on the project's General tab. |
| Data center | eu for a project in Amplitude's EU data center. `us` unless changed. |
| Page view event | The event name page views arrive as. Amplitude's own browser tag uses [Amplitude] Page Viewed. `[Amplitude] Page Viewed` unless changed. |

**Setting it up**

1. In Amplitude, open Settings, then Projects, and pick your project.
2. Copy the API key from its General tab. Choose eu as the data center if the project is in Amplitude's EU region.
3. Paste it here. Amplitude has no test mode, so a test send shows up in the project's live events.

## Its code

In [`src`](src): `amplitude/` and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
