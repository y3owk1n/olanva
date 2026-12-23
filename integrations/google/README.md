# Google

Four things in one: Analytics 4, Google Ads conversions and Customer Match, what the ads cost, and the leads of forms inside them. The Google tag runs in a data layer of its own, so it never mixes with one your site has.

> **How far it's tested:** Built from the vendor's own docs, and not tried against a real account yet.

<!-- From here on, made from the code by `pnpm readmes`. Change the code, not this. -->

## Google Analytics 4

- **What it is:** Analytics.
- **Sends to:** `www.google-analytics.com`, `region1.google-analytics.com`, and `www.googletagmanager.com`.
- **Only about people who allow:** analytics.
- **Hashed before it leaves:** email and phone.
- **On your pages:** it can run there too, but only a purchase can come from both, as it has no way to tell two copies of anything else apart.
- **Oldest event it takes:** 3 days.
- **Tests:** checked by the tool and not counted.

| Setting | |
| --- | --- |
| Measurement Protocol API secret | Secret, kept encrypted. In the same web stream, under Measurement Protocol API secrets: Create. |
| Measurement id | In GA4 under Admin, Data streams, your web stream. Starts with G-. |
| Collection region | eu sends server events to Google's EU endpoint. `global` unless changed. |

**Setting it up**

1. In Google Analytics, open Admin, then Data streams, and pick your web stream. Copy the measurement id, which starts with G-.
2. In the same stream, open Measurement Protocol API secrets, choose Create, and copy the secret.
3. GA4 runs on the page by default and needs no secret there. The secret is only for events sent from the server.

## Google Ads

- **What it is:** Ad platform.
- **Sends to:** `datamanager.googleapis.com`, `oauth2.googleapis.com`, and `www.googletagmanager.com`.
- **Only about people who allow:** marketing.
- **Hashed before it leaves:** email and phone.
- **Ad clicks it is matched by:** `gclid`, `gbraid`, and `wbraid`.
- **On your pages:** it can run there too, under the same event id, so nothing counts twice.
- **Oldest event it takes:** 90 days.
- **Tests:** checked by the tool and not counted.

| Setting | |
| --- | --- |
| Service account key | Secret, kept encrypted. A JSON key of a Google Cloud service account with the Data Manager API on, added as a user of the Google Ads account. |
| Conversion id | In Google Ads, Goals, Conversions, your action, Tag setup: the AW- part of send_to. |
| Conversion label | The part of send_to after the slash. |
| Google Ads account | The account id shown top right in Google Ads, as 123-456-7890. |
| Manager account | Only when access comes through a manager account. Optional. |
| Conversion action id | In the action's address in Google Ads, the ctId value. |
| Conversion action for sales off your site | Optional, for sales in a store, by phone or from a CRM. Google takes these only under an action whose source is Website (Import from clicks). Its ctId value. |

**Setting it up**

1. In Google Ads, open Goals, then Conversions, and pick the action. Under Tag setup, send_to reads AW-<conversion id>/<label>.
2. The action's address in your browser shows ctId=<conversion action id>. Your account id is top right, as 123-456-7890.
3. For sales in a store, by phone or from a CRM, make a second action: New conversion action, Import, then track conversions from clicks. Its ctId goes in the setting for sales off your site.
4. Whoever installed Olanva makes a Google Cloud service account with the Data Manager API turned on, and downloads a JSON key for it.
5. Add the service account's email as a user of the Google Ads account, then paste the whole JSON key here.

## Google Ads Customer Match

- **What it is:** Ad platform, which takes audiences.
- **Sends to:** `datamanager.googleapis.com` and `oauth2.googleapis.com`.
- **Only about people who allow:** marketing.

| Setting | |
| --- | --- |
| Service account key | Secret, kept encrypted. The JSON key file of a service account with access to the Google Ads account. |
| Customer id | The Google Ads account the lists belong to, at the top of Google Ads, such as 123-456-7890. |
| Manager account id | Only when the service account reaches the account through a manager account. Optional. |
| I have accepted Google's Customer Match terms | Google needs them accepted with every upload. Accept them in Google Ads under Tools, Audience manager. |

**Setting it up**

1. In Google Cloud, enable the Data Manager API and make a service account with a JSON key.
2. In Google Ads, under Admin, Access and security, add the service account's email as a user of the account.
3. Accept the Customer Match terms in Google Ads, under Tools, Audience manager, then tick the box here.

## Google Ads spend

- **How:** What each campaign cost each day, read every hour.
- **Reads from:** `googleads.googleapis.com` and `oauth2.googleapis.com`.

| Setting | |
| --- | --- |
| Service account key | Secret, kept encrypted. |
| Google Ads account | Top right in Google Ads, such as 123-456-7890. |
| Manager account | Only when the service account was added to a manager account instead. Optional. |

**Setting it up**

1. In Google Cloud, turn on the Google Ads API and ask for Explorer access on its overview page. It's free, and you need no developer token.
2. Make a service account there and download a JSON key for it. The one you use for Google Ads conversions works too.
3. In Google Ads, open Admin, then Access and security, and add the service account's email as a user. Read only is enough.
4. Paste the whole JSON key here, with your account number from the top right.

## Google Ads lead forms

Adds each person who sends the form in your Google ad, with its campaign.

- **How:** Sends its records as they happen, to an address Olanva gives you.

| Setting | |
| --- | --- |
| Key | Secret, kept encrypted. |
| Counts as | `Lead Created` unless changed. |
| My form's privacy notice says my ad tools hear how a lead turned out |  |

**Setting it up**

1. Make up a key, any long word of up to 50 letters. You type the same one in both places.
2. Connect here first. The next page shows this source's address.
3. In Google Ads, open the lead form, then Lead delivery option, Webhook integration. Paste the address and the key, and send test data.
4. Connect Google Ads spend too, and each campaign goes by its name.

## Its code

In [`src`](src): `ga4/`, `google-ads/`, `google-audiences.ts`, `google-lead-forms.ts`, `google-spend.ts`, `google/`, and `index.ts`. It is made the same way as any [plugin](../../docs/plugins.md), so it is also an example to start from.
