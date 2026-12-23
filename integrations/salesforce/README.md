# Salesforce

Reads leads, contacts and opportunities, so a deal your team closes is credited to the ad that brought the lead.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Salesforce, bringing in

- **How:** Read every five minutes, for what changed.
- **Reads from:** `*.my.salesforce.com`.

| Setting | |
| --- | --- |
| Client id | Secret, kept encrypted. |
| Client secret | Secret, kept encrypted. |
| My Domain | Setup, My Domain, such as acme.my.salesforce.com. |
| Read leads |  |
| Read contacts |  |
| Read opportunities |  |
| Lead converted event | Empty sends no event when a lead converts. `Lead Converted` unless changed. |
| Opportunity stage events | One per line, stage: event, such as Closed Won: Deal Won. |
| Currency | The org's currency, such as USD. Optional. |
| Multi-currency org | Read each opportunity's own currency. |
| Consent fields | One per line, purpose: a checkbox field on leads and contacts, such as marketing: Marketing_Opt_In__c. |
| Visitor id field | The lead and contact field holding the visitor's id, by its API name, such as Visitor_Id__c. Optional. |
| Visitor id form field | The hidden input's name in your forms, when it differs from the field's API name. In Web-to-Lead it is the field's id, such as 00N5e00000AbCdE. Optional. |
| Meta lead id field | The lead and contact field holding the Lead Ads lead id. Optional. |
| TikTok lead id field | The lead and contact field holding the TikTok lead id. Optional. |

**Setting it up**

1. In Salesforce Setup, create an external client app (or connected app) with OAuth, the scope api, and the client credentials flow on.
2. Set its run-as user to one that can read leads, contacts and opportunities.
3. Copy the consumer key and secret.

## Its code

In [`src`](src): `index.ts` and `salesforce/`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
