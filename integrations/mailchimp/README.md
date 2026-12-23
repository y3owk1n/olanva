# Mailchimp

Keeps Mailchimp tags and merge fields up to date from audiences, with chosen events. Whether someone is subscribed is never changed.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Mailchimp

- **What it is:** Messaging, which takes audiences.
- **Sends to:** `*.api.mailchimp.com`.
- **Only about people who allow:** marketing.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| API key | Secret, kept encrypted. |
| Audience ID | Under Audience, Settings, Audience name and defaults. |
| Merge fields | A trait and the merge tag it fills, one a line, such as first_name: FNAME. Each merge field must exist in the audience. |

**Setting it up**

1. In Mailchimp, under Profile, Extras, API keys, create a key.
2. Each Olanva audience becomes a tag of its name in the Mailchimp audience you choose. People new to Mailchimp are added as transactional, so no campaign reaches them until they subscribe.
3. Events you choose go to people already in the audience, named in lower case with underscores, such as order_completed.

## Its code

In [`src`](src): `index.ts` and `mailchimp.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
