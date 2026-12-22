# Plugin index

What the plugins page and Add destination list, and which versions no Olanva may run (D37).
`pnpm build` checks every entry and writes `dist/index.json`. Olanva reads it from
`OLANVA_PLUGIN_INDEX`.

Built-ins are listed from their packages in `integrations/`. Any other plugin is one file in
`plugins/`, named after its package:

```json
{
  "package": "olanva-order-alerts",
  "title": "Order alerts",
  "description": "Posts a line to a chat webhook for each order.",
  "owner": "Acme",
  "repo": "https://github.com/acme/olanva-order-alerts",
  "tier": "community",
  "latest": {
    "version": "1.2.0",
    "url": "https://github.com/acme/olanva-order-alerts/releases/download/v1.2.0/olanva-order-alerts-1.2.0.tgz",
    "integrity": "sha512-..."
  },
  "modules": [{ "kind": "destination", "name": "order-alerts", "title": "Order alerts", "category": "messaging" }],
  "blocked": [{ "versions": "<1.2.0", "reason": "It posted card numbers." }]
}
```

`latest` is where its newest file is, and that file's hash. Olanva refuses a file that doesn't match, so
a new version needs a new entry. For the hash, run
`echo "sha512-$(openssl dgst -sha512 -binary FILE | openssl base64 -A)"`.

`tier` is `community` (listed, not reviewed) or `verified` (the Olanva team reviewed that very file). `blocked` is optional. Each range there stops that
version on every Olanva within a minute, with its reason on the plugins page.
