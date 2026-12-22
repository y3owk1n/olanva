# Plugins

Something you use isn't under **Tools**? There are three ways to add it, and only
an admin can. Open **Tools** and choose **Add your own**.

| Way | For | Needs |
| --- | --- | --- |
| [Make one](#make-one-with-no-code) | A tool that takes events at a web address | Its docs |
| [Use a file](#use-a-file) | A tool someone shared, or a plugin a developer packed | The file |
| [From a link](#from-a-link) | A plugin its maker shares, such as on GitHub | The link |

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

Drop in a tool file, or a plugin a developer packed with `npm pack`. You see what
it does, and the version it would replace, before it is added.

A packed plugin is code. Where it says it sends data and the consent it needs are
the author's word. **Nothing holds a plugin to it, and it runs with full access to
every workspace's data.** Add only ones you trust.

## From a link

Paste the link to the file itself, ending in `.tgz` or `.json`, such as one under
Assets on a GitHub release. Olanva reads it once and keeps it, so it doesn't matter
if the link goes later. The same warning goes for these.

## Once it is added

It loads in a few seconds with no restart. From its panel you can then:

- **choose which workspaces can use it.** Every one can by default.
- **let it run on your sites**, if it has a part for the page. That is off until
  you turn it on.
- **update it**, by adding its newer file. Versions never change on their own.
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

| About | Values |
| --- | --- |
| The event | `event.name` `event.id` `event.time` `event.seconds` |
| The person | `person.email` `person.phone` `person.id` `person.firstName` `person.lastName` `person.emailHashed` `person.phoneHashed` |
| The order | `order.id` `order.value` `order.currency` `order.products` |
| The visit | `page.url` `campaign.source` `campaign.medium` `campaign.name` |

It sends one event a request, and tries again when the tool is down. For batches,
conditions, audiences or a part on your site, write a plugin.

## Write a plugin

A plugin is a package that adds a tool with code. Every built-in tool is made the
same way, so [`integrations/`](../integrations) is 27 working examples.

Olanva is in alpha and the kit's contract can still change. Until 1.0, a new minor
version may break a plugin, and the version range a plugin names is what keeps a
broken one from loading.

To build against the kit, pack it from this repo and install the file in your
plugin:

```sh
pnpm install
pnpm turbo run build --filter @olanva/plugin-kit
cd packages/plugin-kit
pnpm pack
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
  "dependencies": { "@olanva/plugin-kit": "0.1.0", "zod": "4.6.7" },
  "olanva": {
    "kit": "^0.1.0",
    "modules": [
      {
        "kind": "destination",
        "name": "order-alerts",
        "title": "Order alerts",
        "hosts": ["hooks.slack.com"],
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
