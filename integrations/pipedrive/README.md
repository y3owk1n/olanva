# Pipedrive

Reads people and won deals, so a sale your team closes is credited to the ad that brought the lead.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Pipedrive, bringing in

- **How:** Read every five minutes, for what changed.
- **Reads from:** `*.pipedrive.com`.

| Setting | |
| --- | --- |
| API token | Secret, kept encrypted. |
| Company domain | The part before .pipedrive.com in your Pipedrive address, such as acme for acme.pipedrive.com. |
| Read people |  |
| Read deals |  |
| Visitor id field | Optional. The API key of the person field your forms fill with the visitor's id. In Pipedrive under Company settings, Data fields, it is in the field's menu. |
| Visitor id form field | The hidden input's name in your forms, when it differs from the field's API key. Optional. |
| Won deal event | The event a deal won after connecting becomes. `Deal Won` unless changed. |

**Setting it up**

1. In Pipedrive, open your account menu, Company settings, Personal preferences, API.
2. Copy your personal API token.

## Its code

In [`src`](src): `index.ts` and `pipedrive/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
