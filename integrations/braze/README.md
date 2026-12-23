# Braze

Keeps Braze's people up to date from audiences, and gives it chosen events for its Canvases. It updates only people Braze has already, as Braze signs a new email up to be messaged.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Braze

- **What it is:** Messaging, which takes audiences.
- **Sends to:** `*.braze.com` and `*.braze.eu`.
- **Only about people who allow:** marketing.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| REST API key | Secret, kept encrypted. With users.track, users.delete and users.export.ids. |
| REST endpoint | Your Braze instance's REST endpoint, shown under Settings, APIs and identifiers. |
| Traits | Traits to set on each person, such as first_name or plan. Comma separated. |

**Setting it up**

1. In Braze, under Settings, APIs and identifiers, create a REST API key with users.track, users.delete and users.export.ids.
2. Each audience sets a true or false attribute named after it, such as ol_repeat_buyers. Build a Braze segment on that attribute to use it.
3. Only people already in Braze are updated, so the sync never adds anyone Braze could message. Someone who reaches Braze later is updated within a day.
4. Events you choose go to users Braze already has, by your user id or else email, as custom events of the same name. Braze drops one for a user it lacks without saying so, so the log shows it as sent.

## Its code

In [`src`](src): `braze.ts` and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
