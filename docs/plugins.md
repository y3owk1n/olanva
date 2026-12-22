# Plugins

A plugin is an npm package that adds a tool. Every built-in tool is made the
same way, so [`integrations/`](../integrations) is 27 working examples.

## Where this stands

Fluxwren is in alpha, and two things a plugin author needs aren't public yet:

- **The plugin kit, `@fluxwren/plugin-kit`, is not on npm.** To build a plugin
  today, pack the kit from this repo and publish it with your plugin to a
  private registry that your Fluxwren reads.
- **There is no public plugin index.** An install lists only the index you point
  it at, and none by default.

The kit's contract can still change. Until 1.0, a new minor version may break a
plugin, and the version range a plugin names is what keeps a broken one from
loading.

## Install one

Only an admin can. Open **Tools** and choose **Add your own**, or a listed one.

You see where it says it sends data and the consent it needs before anything
installs. That is the author's word. **Nothing holds a plugin to it, and it runs
with full access to every workspace's data.** Install only ones you trust.

It loads in a few seconds with no restart. From its panel you can then:

- **choose which workspaces can use it.** Every one can by default.
- **let it run on your sites**, if it has a part for the page. That is off until
  you turn it on.
- **update it.** Versions never change on their own. The exact version, and that
  of everything it depends on, is pinned when you install.
- **remove it**, once no workspace uses it. Its saved keys are deleted, and events
  still waiting for it are not sent. What it already sent stays in the tool.

## Write one

Pack the kit, and publish it to your registry:

```sh
pnpm install
pnpm turbo run build --filter @fluxwren/plugin-kit
cd packages/plugin-kit
pnpm pack
npm publish fluxwren-plugin-kit-0.1.0.tgz --registry https://npm.shop.example
```

`package.json` says what the plugin adds. Fluxwren shows this before it installs,
and refuses a plugin whose code doesn't match it:

```json
{
  "name": "fluxwren-order-alerts",
  "version": "1.0.0",
  "type": "module",
  "exports": "./dist/index.js",
  "files": ["dist"],
  "dependencies": { "@fluxwren/plugin-kit": "0.1.0", "zod": "4.6.7" },
  "fluxwren": {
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

`src/index.ts` exports it as `fluxwren`:

```ts
import { defineDestination, resultFromResponse, type Plugin } from "@fluxwren/plugin-kit";
import { commerce } from "@fluxwren/plugin-kit/standard";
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

export const fluxwren: Plugin = {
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
import { check, checkFixtures } from "@fluxwren/plugin-kit";
import pkg from "./package.json" with { type: "json" };
import { fluxwren } from "./dist/index.js";

console.log(check(pkg.fluxwren, fluxwren).problems, await checkFixtures(fluxwren));
```

Two empty lists mean it's ready. Publish it to your registry, set
`FW_NPM_REGISTRY`, and add it under Tools.

For more, read the contract in
[`destination.ts`](../packages/plugin-kit/src/destination.ts) and
[`source.ts`](../packages/plugin-kit/src/source.ts). For a real one, start with
[LinkedIn](../integrations/linkedin) (small), [Shopify](../integrations/shopify)
(brings events in) or [Meta](../integrations/meta) (also runs on the page).

## The plugin index

An index is a JSON file that lists plugins under Tools and blocks bad versions.
Set `FW_PLUGIN_INDEX` to its URL. A blocked version stops everywhere within a
minute, with the reason shown. If the index can't be reached, nothing changes.

[`index/`](../index/README.md) has the format and the command that builds one.
