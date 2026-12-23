# HubSpot

Sends people and events to HubSpot, reads its contacts and deals so a closed deal is credited to its ad, and counts HubSpot forms on your site. What it reads never goes back to the same account.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## HubSpot

- **Sends to:** `api.hubapi.com`.
- **Only about people who allow:** whatever you pick when you add it.
- **Oldest event it takes:** 365 days.
- **Erasing a person:** Olanva asks it to delete them too.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. A private app's token with the crm.objects.contacts.write scope. |
| Traits to properties | One per line, trait: HubSpot property, such as plan: plan_name. |

**Setting it up**

1. In HubSpot, Settings, Integrations, Private apps, create an app with the scopes crm.objects.contacts.read and crm.objects.contacts.write.
2. Copy its access token.

## HubSpot, bringing in

- **How:** Read every five minutes, for what changed.
- **Reads from:** `api.hubapi.com`.

| Setting | |
| --- | --- |
| Access token | Secret, kept encrypted. |
| Read contacts |  |
| Read deals |  |
| Lifecycle stage events | One per line, stage: event, such as marketingqualifiedlead: Lead Qualified. |
| Deal stage events | One per line, stage id: event, such as closedwon: Deal Won. |
| Consent properties | One per line, purpose: a contact property holding true or false, such as marketing: ads_opt_in. |
| Meta lead id property | The contact property holding the Lead Ads lead id, for leads that came from Meta. Optional. |
| TikTok lead id property | The contact property holding the TikTok lead id, for leads that came from TikTok. Optional. |
| Visitor id property | The contact property your forms fill with the visitor's id. Optional. |

**Setting it up**

1. In HubSpot, Settings, Integrations, Private apps, create an app with the scopes crm.objects.contacts.read and crm.objects.deals.read.
2. Copy its access token.

## HubSpot forms

Counts each form sent on your site.

- **How:** Runs on your website with the Olanva tag. Nothing is added to your pages by hand.

| Setting | |
| --- | --- |
| Counts as | `Lead Created` unless changed. |
| Only this form | Optional. Its formId in the form's embed code. Leave it out to count every form. |

**Setting it up**

1. Put your form on your site with HubSpot's own embed code.
2. An email, phone or name in the form says who it was, for visitors who allow it.

## Its code

In [`src`](src): `hubspot-forms/`, `hubspot-source/`, `hubspot/`, and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
