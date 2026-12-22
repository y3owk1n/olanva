# Journeys

How the product feels for each user. Output shown is illustrative. The
promises behind it are in `prd/behaviours.md`, cited as B-numbers.

## Marketer: day one

1. Someone on the team runs the compose file or a one-click host template.
   The marketer signs in and creates a workspace for the shop.
2. The home screen is the setup checklist, split into the marketer's part
   and the developer's part. The developer's items are unticked. "Send to
   developer" gives a link to an install page with the keys and the
   Next.js snippet filled in (B171, B172).
3. Items tick as traffic arrives: first page event, cookie after consent,
   consent signal, a server event with request context, a matched
   `Order Completed` pair (B170).
4. The marketer's half: connect Meta, preview, test, publish. Above the
   checklist, one card names their next step with a single button and how
   many steps are done. When the last step ticks, one short confirmation
   shows, and the checklist leaves the home screen for the route map. If page events stop for an hour later, a warning
   comes back (B174).

## Marketer: add TikTok without a ticket

1. In the console, Destinations, Add, TikTok. A guided panel shows where
   TikTok's Events Manager makes an access token, with a screenshot per step.
   The marketer pastes it once. The console checks it against TikTok and
   never shows it again (D19, B124).
2. The standard events the site already sends are mapped by default:
   `Order Completed` to `Purchase`, `Product Added` to `AddToCart`
   (B128). The marketer sets `Order Completed` to deliver on `both` paths.
3. Preview shows the last 100 `Order Completed` events as TikTok payloads.
   Four have no `currency`, and `validate` flags them before anything is sent
   (B126, B136). The marketer adds an override that sets `currency` to `USD`
   when it is missing (D21).
4. Test sends three events with TikTok's test code. They show up in TikTok's
   Test Events tab, and the console shows TikTok's answer (B127).
5. Publish. The draft bar shows the diff, the version is created, and TikTok
   gets events within a minute. No engineer, no deploy (B120, B121).

## Marketer: why does Meta show fewer purchases?

Health for Meta `Purchase`, last 7 days, server path: 1,204 routed, 1,113
sent, 88 skipped because the visitor did not consent to marketing, 3
retrying, 0 dead. The counts add up (B129). Browser path: 1,075 tag fired,
41 unconfirmed (pixels blocked or pages closed early), 88 skipped for
consent. Match signal coverage shows hashed email on 92% and `fbc` on 41%,
down from 70% last week, with a warning (B130). Opening one purchase shows
the pixel's receipt (`tag fired`) and the server delivery with Meta's
response, the same `event_id` on both (B34, B40). The gap is consent and
attribution, not lost data, and the marketer can show why.

## Marketer: a bad change, undone

A mapping change sends `value` in cents. Health stays green but the alert
on `Order Completed` value fires (B131). History shows the version, its
author and its diff. Rollback publishes the previous version as a new one
(B121), and events from then on are right.

The hour already sent stays wrong in the vendors. They keep the first copy of
an event id, so a replay with the same ids changes nothing, and new ids
would count every purchase twice. The console lists the affected deliveries
per destination so the marketer knows what each report overstates. This is
the case preview and `validate` exist to prevent (D20, D21).

## Engineer: one-time install

1. `docker compose up` from the repo's `compose.yaml` starts Postgres,
   RustFS for object storage, the collector, the worker and the console.
2. `fluxwren init` creates the first admin and two sources, `web` and `api`, and
   prints their write keys.
3. They add the Next.js recipe, a rewrite from `/_e/:path*` to the
   collector (D4), and one script tag:

   ```html
   <script src="/_e/v1/sdk.js" data-key="wk_web_123" async></script>
   ```

4. `fluxwren tail` shows page events arriving with an ephemeral anonymous id and
   `consent: pending` until the CMP answers (B5, B52).
5. They add `track` calls with standard event names, and the server SDK in
   the order handler. From here on the marketer runs the console.

## Engineer: a purchase from the backend

The order confirmation handler runs on the server. The thank-you page also
tracks the purchase in the browser. Both pass the order id as the dedup key,
so both derive the same event id without talking to each other (D8).

```ts
await fluxwren.fromRequest(req).track("Order Completed", order, { dedupKey: order.id });
```

The event carries the browser's anonymous id, session, consent, `_fbp`,
`_fbc` and `gclid` with no glue code (B20). Meta gets the browser pixel
`Purchase` and the Conversions API `Purchase` with the same `event_id` and
counts one (B40). GA4 gets a Measurement Protocol event with the
`client_id` and `session_id` from the request's GA cookies, so it lands in
the right session (B43).

## Engineer: a webhook with no browser

A payment provider calls the backend with no cookies. The handler looks up
the user and sends:

```ts
await fluxwren.track("Subscription Renewed", props, { userId, consent: storedConsent });
```

Without `consent` the router treats the event as `necessary` only, and the
console shows marketing destinations as `skipped: consent` (B24).

## Data engineer: a destination was down for a day

TikTok returned 500s for six hours. Deliveries retried with backoff and
caught up when it recovered (B31). A schema change on their side then
returned 400 for a new field, and those went to the dead letter queue. After
the module fix ships:

```
$ fluxwren replay --destination tiktok --from dead
replaying 4,212 deliveries to tiktok ... 4,212 sent
```

Each replayed event keeps its original event id, so TikTok dedups any that
had landed (B36).

## Privacy owner: an erasure request

```
$ fluxwren erase --email jane@example.com
profile p_8f2c (3 identifiers) suppressed
raw log key deleted (crypto-shredded)
meta: deletion not offered by vendor, listed in report
mixpanel: deletion requested (task 9912)
posthog: deletion requested
```

Later events carrying any of Jane's identifiers are dropped at the router
(B91). The report lists which vendors confirmed deletion and which offer no
API (B92).

## Marketer: a change that needs approval

Approvals are on for conversion events. The marketer changes the Google Ads
conversion for `Lead Created` and asks a colleague to review. The colleague
sees the diff and the preview payloads and approves. The marketer then fixes
a typo, which clears the approval, so the colleague approves again. Publish
(B150, B151). A week later a bad change ships anyway, and the marketer rolls
back at once without waiting for anyone (B153).

## Marketer: an event without a ticket

The marketer wants `Demo Requested` when the "Book a demo" form is
submitted. Under Tracking they press Track something, name it, and choose to
click it on their site. The site opens, they click the form, add the plan
name as a detail, and come back to add it (B167, B261). Trying it on the live
site shows what would be sent. The event's page tells them to publish, then
that it waits for the first one, then that it is coming in. The change goes through preview and approval, and ships on publish
(B160, B162, B163). After a site redesign the rule fires zero times, and the
next morning's alert says so (B164).

## Marketer: CRM deals back to the ad platforms

A visitor clicks a Google ad, lands with a `gclid`, consents and fills the
demo form. The codeless form rule names the email field as its identify
field, so the web profile gets the email, and the profile keeps the `gclid`
(B161, D27). HubSpot's record for that email carries the marketing opt-in,
which the source maps to the `marketing` purpose (B59). Three weeks later sales
moves the HubSpot deal to Closed Won. The HubSpot pull source sees the change
on its next run, maps it to `Deal Won` with the deal amount, and resolves it
to the profile by email (B183, B184). Google Ads gets an offline conversion
with that `gclid` and the value. Meta gets it with `action_source`
`system_generated` (B185, B186). Fluxwren also writes "Last page viewed" to
the HubSpot contact, and HubSpot's resulting change does not come back as a
new event (B187).

## Marketer: an audience for ads

The marketer builds "Bought 2+ times in 90 days, not in the last 30" from
event conditions on `Order Completed`. The builder shows 4,120 members, 88%
with a hashable email (B114). After approval and publish it syncs to Meta and
Google as deltas. Each destination shows the vendor's reported status and
last sync time (B111, B115). A customer who asks to be erased drops out at
the next sync (B116).

## Marketer: who is this customer?

A customer writes in saying they never got their discount. The marketer
types their email into Profiles. The profile shows the email, the phone
from the checkout and the anonymous id from their first visit, with the
`gclid` from the ad they clicked. Consent shows `marketing` granted by the
banner two weeks ago. Activity shows `Order Completed` twice with its value,
and the audiences show they joined "Bought 2+ times" yesterday, so the
win-back email went out. Opening an order from the recent events shows
exactly what Klaviyo got (B214).

## Marketer: a win-back in Klaviyo

The team sends from Klaviyo. The marketer syncs the audience "Bought 2+
times, none in 60 days" to Klaviyo with `first_name`, and picks
`Order Completed` as an event Klaviyo gets. A Klaviyo flow triggers on
joining the list and stops when an `Order Completed` arrives. Klaviyo sends
the email, and its unsubscribe stays Klaviyo's (B190, B213).

