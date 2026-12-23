# Dittofeed

Keeps Dittofeed's people up to date from audiences, with chosen events for its journeys. Audiences are kept as traits, which its segments can use.

> **How far it's tested:** Built from Dittofeed's docs and source, and not tried against a live install yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Dittofeed

- **What it is:** Messaging, which takes audiences.
- **Sends to:** `app.dittofeed.com`.
- **Only about people who allow:** marketing.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Write key | Secret, kept encrypted. |
| Admin API key | Secret, kept encrypted. Used to delete people on an erasure. |
| Dittofeed URL | Where your Dittofeed API answers, such as https://dittofeed.example.com. |
| Workspace ID |  |
| Traits | Traits to set on each person, such as first_name or plan. Comma separated. |

**Setting it up**

1. In Dittofeed, under Settings, copy the write key, create an admin API key, and note the workspace ID.
2. Each audience sets a true or false trait named after it, such as ol_repeat_buyers, on the user with the same user ID. Build a Dittofeed segment on that trait to use it.
3. Events you choose go to users by your user id, as track events of the same name.

## Its code

In [`src`](src): `dittofeed.ts` and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
