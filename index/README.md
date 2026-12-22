# Plugin index

What the plugins page and Add destination list, and which versions no Fluxwren may run (D37).
`pnpm build` checks every entry and writes `dist/index.json`. A Fluxwren reads it from
`FW_PLUGIN_INDEX`.

Built-ins are listed from their packages in `integrations/`. Any other plugin is one file in
`plugins/`, named after its package:

```json
{
  "package": "fluxwren-order-alerts",
  "title": "Order alerts",
  "description": "Posts a line to a chat webhook for each order.",
  "owner": "Acme",
  "repo": "https://github.com/acme/fluxwren-order-alerts",
  "tier": "community",
  "modules": [{ "kind": "destination", "name": "order-alerts", "title": "Order alerts", "category": "messaging" }],
  "blocked": [{ "versions": "<1.2.0", "reason": "It posted card numbers." }]
}
```

`tier` is `community` (listed, not reviewed) or `verified` (reviewed by the Fluxwren team and
published from CI with npm provenance). `blocked` is optional. Each range there stops that
version on every Fluxwren within a minute, with its reason on the plugins page.
