# Plugin ecosystem

How 24 projects package, list and trust their integrations, and what that
means for Olanva. Gathered 2026-12-22 by four research passes over each
project's own docs, repos and blog posts. Quotes were checked against page
text by those passes, not again here. Anything a pass could not confirm is
left out.

## Where Olanva stands

- 27 destinations and 8 sources, compiled into two private packages
  (`@olanva/destinations`, `@olanva/sources`).
- Plugins (D30, B235) are npm packages with a `olanva` field. An admin
  installs one by name. It is pinned by version and integrity, installed
  with `--ignore-scripts`, and loaded in the api, ingest and worker with no
  restart. Its hosts and purposes are shown before install.

Gaps found while checking:

1. No public kit. A plugin can't import the module types or the helpers
   built-ins use (`pii`, `prepare`, `e164`, `@olanva/spec` standard
   events, fixtures). The trial plugin was plain JavaScript for this reason.
2. No host-version field. The manifest is a strict object, so a field added
   later makes a new plugin fail on an older Olanva.
3. The pinned hash covers the plugin package only. Its dependencies resolve
   at install, per process.
4. Declared hosts are shown and feed the browser's CSP. Server code is not
   held to them.

## What others do

| Project        | First-party code               | Third-party code                 | Listing                                   | Trust                                        |
| -------------- | ------------------------------ | -------------------------------- | ----------------------------------------- | -------------------------------------------- |
| Segment        | One monorepo with partner code | Same repo by PR                  | In-app catalogue                          | Partner program, beta gates, "partner owned" |
| RudderStack    | Two first-party repos          | Same repos by PR                 | Config repo pushed to DB                  | Maintainer review                            |
| Airbyte        | Monorepo, one image each       | Same repo, or any image          | `metadata.yaml` compiled to registry JSON | Certified, Marketplace, Custom, Archived     |
| Meltano        | Own repos                      | Own repos                        | Index repo, YAML per variant              | Quality score, maintainer type               |
| PostHog CDP    | Templates in monorepo          | None                             | In-app                                    | Status only                                  |
| Jitsu 2.0      | Functions in monorepo          | Docker images                    | Scraped from Airbyte                      | Image allow and deny list                    |
| Terraform      | Own repos (`hashicorp/*`)      | Own repos                        | Registry from GitHub releases             | Official, Partner, Community, signed         |
| OpenTofu       | Same                           | Same                             | Repo of JSON per provider                 | Issue-form review                            |
| Grafana        | Moving out to own repos        | Own repos                        | Catalogue API                             | Signature levels, manual review              |
| OTel Collector | Core plus contrib monorepo     | Custom builds                    | `metadata.yaml` per component             | Stability levels, codeowner counts           |
| Backstage      | Core repo                      | `community-plugins` repo, or own | YAML per plugin                           | Owners, monthly bumps, archive               |
| Steampipe      | Own repos                      | Own repos                        | Hub, front matter                         | Curated by Turbot                            |
| n8n            | Monorepo, built in             | npm packages                     | Keyword plus own API                      | Verified needs provenance, no deps           |
| Directus       | Built in, Labs repo            | npm packages                     | Registry mirrors npm                      | Sandbox by default                           |
| Strapi         | Monorepo plugins               | npm packages                     | Submission                                | "Made by Strapi", verified                   |
| Medusa         | Monorepo providers             | npm packages                     | npm scrape, monthly vetting               | Curated                                      |
| Payload        | Monorepo, lockstep             | npm, GitHub topic                | Topic                                     | Official, community                          |
| Node-RED       | Core plus `node-red-nodes`     | npm packages                     | Manual submission                         | Scorecard, version check at load             |
| Obsidian       | Built in                       | Own repos                        | Directory, was a JSON file                | Scan every version                           |
| Raycast        | One monorepo for all           | Same repo by PR                  | Store                                     | Review every extension                       |
| Home Assistant | Core repo                      | Own repos                        | Marketplace (was HACS)                    | Quality scale, version blocklist             |
| Homebrew       | `homebrew/core`                | Taps                             | Signed JSON API                           | Notability bar, tap trust                    |
| VS Code        | Built in                       | Own repos                        | Marketplace                               | Verified publisher, scan, blocklist          |
| Zed            | Path in main repo              | Own repos                        | Index repo of submodules                  | Review every submission                      |

## Patterns

1. **One format, tiers for trust.** Terraform's `hashicorp/aws`, Grafana's
   own plugins, Strapi's `@strapi/plugin-graphql` and Zed's built-in
   extensions use the same format as everyone else's. A badge or namespace
   says who stands behind it.
2. **First-party code usually stays in the main repo.** Every CDP here and
   most npm hosts do it, and Payload moved its plugins back in. The ones that
   split (Terraform 2017, Grafana now, Backstage 2024) had hundreds of
   integrations, many maintainers, and core releases holding up provider
   fixes. Terraform: "small bug fixes, new features, or security releases
   for a single provider are blocked until the next release".
3. **A community monorepo costs review time.** Airbyte: "community pull
   requests piled up faster than we could review them". Backstage called
   orphaned plugins "a significant workload for the core maintainers team".
   HACS inclusion took "months". Raycast and Zed ration review.
4. **The listing is an index apart from the code.** OpenTofu, Backstage,
   Meltano, Zed and Airbyte keep one small file per integration in a repo,
   compiled into a catalogue. Node-RED stopped crawling npm because it was
   fragile. Directus and n8n run their own index so they can delist and
   block.
5. **Compatibility is declared and checked.** Grafana's `grafanaDependency`,
   VS Code's `engines.vscode`, Node-RED skipping a mismatch at load,
   Obsidian's `versions.json`, Meltano's `requires_meltano`.
6. **The host can block a bad version.** Home Assistant's version floors,
   VS Code's blocklist with uninstall, Obsidian pulling a failing update
   within 24 hours. All rely on pinned versions.
7. **Almost nobody sandboxes.** Trust comes from who publishes, checksums,
   provenance and an admin's choice. Directus and Zed are the exceptions.
   n8n and Directus also install and update with no restart, as Olanva
   does.
8. **Lookalike names are the live attack.** Reported 2026 incidents in n8n
   (OAuth tokens stolen through fake Google Ads nodes) and Strapi
   (`postinstall` payloads in unscoped `strapi-plugin-*` names). Sources are
   security vendors, not the projects. `--ignore-scripts` stops the second
   kind. Neither is stopped by review of the first version only.

Two CDPs moved away from in-process third-party code. Jitsu Classic loaded
npm destination plugins much like Olanva does, and 2.0 dropped them.
PostHog's GitHub-downloaded apps gave way to a bytecode VM. Neither project
gives its reason, so this is an observation, not a lesson.

## What WordPress shows

Read 2026-12-22. It has the most plugins of anyone, and the most trouble with them.

- A plugin can name its own update host with
  [`Update URI`](https://make.wordpress.org/core/2021/06/29/introducing-update-uri-plugin-header-in-wordpress-5-8/),
  so a private one is never replaced by a public one of the same name.
- Automatic updates are
  [opt-in, plugin by plugin](https://wordpress.org/documentation/article/plugins-themes-auto-updates/).
- The [rollback proposal](https://make.wordpress.org/core/2024/04/19/merge-proposal-rollback-auto-update/)
  puts the old version back when an automatic update breaks the site.
- Trust carries over to every later version, and that is what gets attacked. In 2026
  [a buyer of 25 plugins put backdoors in them](https://www.patchstack.com/articles/critical-supply-chain-compromise-on-20-plugins-by-essentialplugin/),
  and [a vendor's own update channel shipped some](https://www.wordfence.com/blog/2026/06/psa-supply-chain-compromise-targets-shapedplugin-backdoored-pro-plugins-distributed-via-official-channels/).

So what a plugin may do has to be asked for and enforced, version by version (D42).

## Recommendation

**One contract for every integration.** Each built-in becomes a package with
the same `olanva` manifest, built on a published `@olanva/plugin-kit`
(module types, `defineDestination`, hashing, phone and standard event
helpers, a contract test runner). Built-ins pass the same contract tests as
anyone's. This is the "everything is a plugin" part.

**Built-ins stay in this repo and ship in the image.** One folder of
packages, released and tested with core. A fresh install has every built-in
with no registry. Splitting repos pays off at hundreds of integrations and
many maintainers. Olanva has 35 and one team. Revisit when an outside
team owns a built-in, or when integration fixes wait on core releases.

**Third-party plugins live in their own repos and npm packages.** No single
community repo, because review would fall on the core team.

**One index repo lists everything.** `olanva/plugins` holds one small file
per plugin: package, title, category, logo, owner, repo, the Olanva
versions it works with, and its tier. CI checks each entry against the kit
and npm provenance. It compiles to a JSON file the console reads. Tiers:

- **Built-in**: made and shipped by Olanva.
- **Verified**: reviewed by Olanva, published from CI with provenance.
- **Community**: listed, not reviewed.

The index also carries a blocklist of bad versions. A self-hoster can point
at their own index or turn it off.

**For marketers** the repo question is invisible. "Add destination" shows
every tool in one list with its badge. A tool not yet installed says so, and
an admin installs it from there in one step.

## Before any outside plugin

1. Add a host-version range to the manifest, and let the strict check accept
   fields newer than the host knows.
2. Publish the kit, so a plugin is typed against the same contract as a
   built-in.
3. Pin a plugin's whole install, not only its top package (ship its lock, or
   require a single bundled file as n8n's verified tier does).
4. Say plainly in the console that declared hosts are a statement by the
   author, not a fence, until a sandbox exists (D36).

## Not now

- Sandboxing, which arrives with a hosted mode (D36).
- Paid plugins.
- Publishing each built-in to npm so one can be upgraded ahead of a release.
  This is Terraform's reason to split, and worth doing once there is demand.

## Sources

Segment https://github.com/segmentio/action-destinations,
https://www.twilio.com/docs/segment/partners.
Airbyte https://docs.airbyte.com/integrations/connector-support-levels,
https://airbyte.com/blog/introducing-certified-community-connectors,
https://airbyte.com/learn/six-new-airbyte-connectors.
Meltano https://docs.meltano.com/contribute/connectors.
PostHog https://posthog.com/blog/how-we-built-an-app-server.
Jitsu https://github.com/jitsucom/jitsu-sdk.
Terraform https://www.hashicorp.com/en/blog/upcoming-provider-changes-in-terraform-0-10,
https://developer.hashicorp.com/terraform/registry/providers.
OpenTofu https://github.com/opentofu/registry.
Grafana https://github.com/grafana/grafana/issues/129731,
https://grafana.com/developers/plugin-tools/publish-a-plugin/publish-a-plugin.
OTel https://github.com/open-telemetry/opentelemetry-collector/blob/main/docs/component-stability.md.
Telegraf https://github.com/influxdata/telegraf/blob/master/EXTERNAL_PLUGINS.md.
Backstage https://github.com/backstage/backstage/issues/20266,
https://backstage.io/blog/2024/04/19/community-plugins/.
Steampipe https://steampipe.io/docs/develop/plugin-release-checklist.
n8n https://docs.n8n.io/integrations/creating-nodes/build/reference/verification-guidelines/,
https://docs.n8n.io/integrations/community-nodes/risks/,
https://www.endorlabs.com/learn/n8mare-on-auth-street-supply-chain-attack-targets-n8n-ecosystem.
Directus https://directus.com/resources/building-a-marketplace.
Strapi https://community.strapi.io/help/market-guidelines,
https://safedep.io/malicious-npm-strapi-plugin-events-c2-agent/.
Medusa https://medusajs.com/blog/integrations-dec25.
Payload https://github.com/payloadcms/plugin-seo.
Node-RED https://nodered.org/blog/2022/01/31/introducing-scorecard,
https://discourse.nodered.org/t/flow-library-not-detecting-updated-modules/25254.
Obsidian https://obsidian.md/blog/future-of-plugins/.
Raycast https://www.raycast.com/blog/how-raycast-api-extensions-work.
Home Assistant https://www.home-assistant.io/blog/2026/11/04/release-202611/,
https://contributors.home-assistant.io/core/quality-scale/.
Homebrew https://docs.brew.sh/Package-Acceptance-Policy, https://docs.brew.sh/Tap-Trust.
VS Code https://developer.microsoft.com/blog/security-and-trust-in-visual-studio-marketplace/.
Open VSX https://blogs.eclipse.org/post/mikaël-barbero/open-vsx-security-update-october-2025.
Zed https://github.com/zed-industries/extensions.
