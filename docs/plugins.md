# Plugins

Something you use isn't under **Tools**? There are three ways to add it, and only
an admin can. Open **Tools** and choose **Add your own**.

| Way                                | For                                                   | Needs    |
| ---------------------------------- | ----------------------------------------------------- | -------- |
| [Make one](#make-one-with-no-code) | A tool that takes events at a web address             | Its docs |
| [Use a file](#use-a-file)          | A tool someone shared, or a plugin a developer packed | The file |
| [From a link](#from-a-link)        | A plugin its maker shares, such as on GitHub          | The link |

## Make one, with no code

Say what the tool is called, where it takes events and how its key goes, then
pick what each of its fields holds, such as the email or the order's amount.
What it would get for an order shows beside it as you go.

**Quicker:** find an example in the tool's docs that starts with `curl`, and paste
it. The address, the header its key goes in and the fields fill themselves in. The
example's own key is left out.

Then choose **Set up** in a workspace, give your key, and send a test.

It is kept as a small file with no code in it, so it can send only what it lists,
and only to the address it shows. **Save its file** gives you a copy to share, and
**Change it** opens it again. The [format](#the-tool-file) is below, for more than
the page can do.

## Use a file

Drop in a tool file, or a plugin a developer packed (`.tgz`). You see what
it does, and the version it would replace, before it is added.

## From a link

Paste the link to the file itself, ending in `.tgz` or `.json`, such as one under
Assets on a GitHub release. Olanva reads it once and keeps it, so it doesn't matter
if the link goes later.

## What it may do

A plugin asks, and you turn on what you allow. **Everything starts off**, each time:

| It asks to                                         | Off, or not asked for                                                  |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| Send data to named places                          | It gets no events. Every place it didn't name is refused either way    |
| Bring data in, such as orders                      | It can't add any                                                       |
| See personal details (email, phone, name, address) | They are taken out before it gets an event                             |
| Run a script on your sites                         | It works from the server only. **Nothing can hold a script on a page** |

It also says which visitors it needs a yes from, and Olanva checks that before it
sends.

Its code runs sealed off from your server, so it can't read files, keys or other
tools' data. Every new version asks again, with anything it wants on top marked
**New** and what you had allowed marked **Was on**.

**What this can't do:** a tool can still misuse the data you allowed it. It serves every
workspace that may use it, so it can know of all of them. Personal
details are found by the name of the field, or by looking like an email. A script on
your site can read everything on the page, so turn that on only for makers you trust.

## Once it is added

It loads in a few seconds with no restart. From its panel you can then:

- **choose which workspaces can use it.** Every one can by default.
- **change what it may do**, at any time.
- **update it.** Olanva looks for a newer version once a day, where the plugin says or at
  the link it came from, and shows it under **Tools**. It changes nothing until you
  allow it. One added from a file with no such link is updated by adding its newer file.
- **go back** to any of its last three versions. One that doesn't start is never put
  in place at all, so what works keeps working.
- **turn it off**, which keeps its keys, its settings and what you allowed.
- **remove it**, once no workspace uses it. Its saved keys are deleted, and events
  still waiting for it are not sent. What it already sent stays in the tool.

## The tool file

```json
{
  "olanva": "tool",
  "version": "1.0.0",
  "name": "acme-rewards",
  "title": "Acme Rewards",
  "category": "messaging",
  "purposes": ["marketing"],
  "settings": [{ "key": "apiKey", "title": "API key", "secret": true }],
  "request": {
    "url": "https://api.acme.example/v2/activities",
    "headers": { "Authorization": "Bearer {{settings.apiKey}}" },
    "body": {
      "activity": "{{event.name}}",
      "member": { "email": "{{person.email}}" },
      "points": "{{order.value}}",
      "coupon": "{{properties.coupon}}"
    }
  },
  "events": { "Order Completed": "purchase" },
  "needs": ["person.email"]
}
```

- **A field is left out** when the event doesn't have what it names.
- **`needs`** is what an event has to have. Without it nothing is sent, and the
  event says why.
- **`events`** gives the tool's own name for each event it takes. Leave it out to
  send every tracked event.
- **`settings`** are asked for in each workspace. Secret ones are encrypted.
- **`format`** in `request` can be `form` instead of `json`.
- **The host is written out**, as it is what you agree to. Only its first word can
  be a setting, such as `https://{{settings.region}}.acme.example`.

A field can hold any of these, or `{{properties.x}}` and `{{traits.x}}` for
anything else you track:

| About      | Values                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ |
| The event  | `event.name` `event.id` `event.time` `event.seconds`                                                                     |
| The person | `person.email` `person.phone` `person.id` `person.firstName` `person.lastName` `person.emailHashed` `person.phoneHashed` |
| The order  | `order.id` `order.value` `order.currency` `order.products`                                                               |
| The visit  | `page.url` `campaign.source` `campaign.medium` `campaign.name`                                                           |

It sends one event a request, and tries again when the tool is down. For batches,
conditions, audiences or a part on your site, write a plugin.

## Write a plugin

A plugin is a package that adds a tool with code. Every built-in tool is made the
same way, so [`integrations/`](../integrations) has a working example of each kind.

Olanva is in alpha and the kit's contract can still change. Until 1.0, a new minor
version may break a plugin, and the version range a plugin names is what keeps a
broken one from loading.

Your Olanva gives out the kit it runs, so you build against exactly that:

```sh
pnpm add https://olanva.example.com/plugin-kit.tgz zod
```

`package.json` says what the plugin adds. Olanva shows this before it installs,
and refuses a plugin whose code doesn't match it:

```json
{
  "name": "olanva-order-alerts",
  "version": "1.0.0",
  "type": "module",
  "exports": "./dist/index.js",
  "files": ["dist"],
  "dependencies": { "@olanva/plugin-kit": "https://olanva.example.com/plugin-kit.tgz", "zod": "4.6.7" },
  "olanva": {
    "kit": "^0.1.0",
    "modules": [
      {
        "kind": "destination",
        "name": "order-alerts",
        "title": "Order alerts",
        "hosts": [],
        "hostSettings": ["url"],
        "purposes": ["analytics"]
      }
    ]
  }
}
```

`src/index.ts` exports it as `olanva`:

```ts
import { defineDestination, resultFromResponse, type Plugin } from "@olanva/plugin-kit";
import { commerce } from "@olanva/plugin-kit/standard";
import { z } from "zod";

const orderAlerts = defineDestination<{ url: string }>({
  name: "order-alerts",
  title: "Order alerts",
  category: "messaging",
  settings: z.object({ url: z.url().meta({ title: "Webhook URL" }) }),
  secrets: [],
  defaultPath: "server",
  purposes: ["analytics"],
  // What to send for an event. The console shows this in its preview.
  map: (e) => {
    const order = commerce(e["properties"] as Record<string, unknown> | undefined);
    return { text: `New order ${order.orderId ?? ""}: ${order.value ?? 0} ${order.currency ?? ""}` };
  },
  validate: () => [],
  maxEventAgeMs: 86_400_000,
  server: {
    batchSize: 20,
    send: (payloads, settings, ctx) =>
      Promise.all(
        payloads.map(async (p) =>
          resultFromResponse(
            await ctx.fetch(settings.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) }),
            ctx.now,
          ),
        ),
      ),
  },
});

export const olanva: Plugin = {
  destinations: [orderAlerts],
  fixtures: {
    "order-alerts": [
      {
        name: "an order",
        settings: { url: "https://hooks.slack.com/x" },
        event: { type: "track", event: "Order Completed", messageId: "m1", properties: { value: 70, currency: "USD", order_id: "1001" } },
        expected: { text: "New order 1001: 70 USD" },
      },
    ],
  },
};
```

Test it with the checks every built-in passes:

```ts
import { check, checkFixtures } from "@olanva/plugin-kit";
import pkg from "./package.json" with { type: "json" };
import { olanva } from "./dist/index.js";

console.log(check(pkg.olanva, olanva).problems, await checkFixtures(olanva));
```

Two empty lists mean it's ready. Pack it, and add the file under **Tools**:

```sh
npm pack
```

Olanva puts its own `@olanva/plugin-kit` and `zod` beside it, and fetches nothing
else, so bundle anything more your code needs. To share it, attach the file to a
release in your repo and give people its link.

### What a plugin asks for

Beside `modules`, `updates` is a link where its newest file always is, such as
`https://github.com/acme/order-alerts/releases/latest/download/order-alerts.tgz`. A
tool file can have it too. `source` is a link to where its code can be read, which the
console shows. For each module:

| Field          | Asks for                                                             |
| -------------- | -------------------------------------------------------------------- |
| `hosts`        | The places it sends to, such as `api.acme.com` or `*.acme.com`       |
| `hostSettings` | Settings that hold an address of the user's own, as `url` does above |
| `personal`     | `true` to see email, phone, name and address                         |
| `purposes`     | The consent a visitor has to give                                    |
| `browser`      | Its script for the page, as a path in the file                       |

### Watch the site

A source of the kind `page` runs with the Olanva tag and tracks what happens there, such as a
booking made in a calendar on the page. It needs `browser` in `package.json`, and an admin has
to allow both bringing data in and the script. It has settings and no secrets, as a page shows
everything it has.

```ts
// src/index.ts
import { defineSource, eventSetting, type Plugin } from "@olanva/plugin-kit";
import { z } from "zod";

export const olanva: Plugin = {
  sources: [
    defineSource({
      name: "acme-booking",
      title: "Acme Booking",
      kind: "page",
      about: "Counts each booking made on your site",
      // The marketer picks the event from a list. colourSetting asks for a colour the same way.
      settings: z.object({ event: eventSetting("Lead Created") }),
      secrets: [],
    }),
  ],
};
```

```ts
// src/part.ts, bundled into the file package.json names
import { onMessage, register } from "@olanva/plugin-kit/browser";

register("acme-booking", {
  start(page, settings) {
    onMessage(["book.acme.example"], (data: any) => {
      if (data?.type !== "booked") return;
      page.identify({ email: data.email });
      page.track(settings.event, { form: "Acme" }, { dedupKey: data.id });
    });
  },
});
```

**Let the site draw it.** If your plugin shows something, return what it does from `start`.
The site's own code gets it by `olanva.plugin("acme-booking", (own) => ...)`, and can use
its own design. Build what you draw on the same functions, and don't draw while the site
does. `ownCode` in the source is the example its page shows for a developer.
[How did you hear about us?](../integrations/how-heard) does all of this. `surface` from
`@olanva/plugin-kit/browser` keeps what you draw apart from the site's styles and on top of
its windows.

`track` waits for the visitor's consent like any event. `identify` keeps an email, a phone
number or a name, only for a visitor who allows an id. Bundle it as one script that runs by
itself, as [Tally](../integrations/tally) does.

### Hear from an app

A source of the kind `webhook` gets what an app sends. Beside `verify` and `hook`:

- **`greet`** answers an app that checks an address with a GET first, as Meta does.
- **`code`** on an event is a code from `page.code()` that someone passed on. The event becomes
  that visitor's.
- **`context.arrived: true`** says someone came by the app and not by a site, with
  `context.campaign`. **`ad`** names the ad, and its campaign is filled in when that platform's costs
  are connected.

[WhatsApp](../integrations/whatsapp) uses all of them.

**An app that tells of a sale and not of the visit.** The source can have a script beside its webhook,
named by `browser` like a page source's. `page.onVisitor((id) => ...)` tells it who the visitor is each
time they answer, or `undefined` for one who allows no id. Put the id where the app gives it back, and
use it as `anonymousId` in `hook`. The script is given no settings. [Stripe](../integrations/stripe) does
this with a payment link.

### What it runs in

Your code, but for a script on the page, runs in a sealed JavaScript engine, not in Node:

- **It is ES modules**, with everything it needs inside the file but the kit and zod.
- **`ctx.fetch` is the only way out**, over https, to what you asked for. It sends
  text, form fields or bytes, and answers of up to 10 MB come back as text.
- **From Node there is** `createHash`, `createHmac`, `timingSafeEqual`, `randomBytes`
  and `randomUUID` in `node:crypto`, and a small `Buffer`. There are no files and
  no other Node modules.
- **It gets a second to think at a stretch**, half of each minute, 64 MB, and two
  minutes an answer. Waiting on a request doesn't count as thinking.
- **Up to 20 requests go at once**, and the rest wait their turn. Nothing goes on once
  your function has answered.
- **What you answer has to fit the contract**, or it is refused with the reason.
- **`settings` is a `z.object`**. A plugin can't be a warehouse.

For more, read the contract in
[`destination.ts`](../packages/plugin-kit/src/destination.ts) and
[`source.ts`](../packages/plugin-kit/src/source.ts). For a real one, start with
[LinkedIn](../integrations/linkedin) (small), [Shopify](../integrations/shopify)
(brings events in) or [Meta](../integrations/meta) (also runs on the page).

## The plugin index

An index is a JSON file that lists plugins under Tools and blocks bad versions.
Set `OLANVA_PLUGIN_INDEX` to its URL. There is no public one yet. A blocked version stops everywhere within a
minute, with the reason shown. If the index can't be reached, nothing changes.

[`index/`](../index/README.md) has the format and the command that builds one.
