import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DestinationModule, Fixture, Manifest, Plugin, SourceModule } from "@olanva/plugin-kit";

// Every tool that comes with Olanva (D27, D37, D72). Each is a package under integrations/, made like any plugin,
// and this package's own dependencies are the list of them. Adding one there is all there is to do here.
const require = createRequire(import.meta.url);
const listed = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  dependencies: Record<string, string>;
};
const names = Object.keys(listed.dependencies).filter((n) => n !== "@olanva/plugin-kit");

// By package name.
export const builtIns: Record<string, Plugin> = Object.fromEntries(
  await Promise.all(names.map(async (n) => [n, ((await import(n)) as { olanva: Plugin }).olanva] as const)),
);

// The ones the console lists before the rest.
const FIRST = {
  destinations: [
    "webhook",
    "posthog",
    "mixpanel",
    "amplitude",
    "meta",
    "tiktok",
    "linkedin",
    "snapchat",
    "pinterest",
    "reddit",
    "microsoft-ads",
    "chatgpt",
    "whatsapp-results",
    "ga4",
    "google-ads",
    "hubspot",
    "postgres",
    "clickhouse",
    "bigquery",
    "snowflake",
    "meta-audiences",
    "google-audiences",
    "tiktok-audiences",
    "klaviyo",
    "customerio",
    "braze",
    "mailchimp",
    "brevo",
    "dittofeed",
  ],
  sources: [
    "any-webhook",
    "signed-webhook",
    "shopify",
    "woocommerce",
    "stripe",
    "hubspot",
    "hubspot-forms",
    "salesforce",
    "pipedrive",
    "gohighlevel",
    "meta-ads-spend",
    "meta-lead-forms",
    "google-ads-spend",
    "google-lead-forms",
    "linkedin-ads-spend",
    "tiktok-ads-spend",
    "snapchat-ads-spend",
    "pinterest-ads-spend",
    "chatgpt-ads-spend",
    "calendly",
    "calendly-people",
    "calcom",
    "calcom-people",
    "typeform",
    "typeform-people",
    "tally",
    "wordpress-forms",
    "callrail",
    "whatsapp",
    "whatsapp-business",
    "how-heard",
    "consent-banner",
  ],
};
function byName<M extends { name: string }>(modules: M[], first: string[]): Record<string, M> {
  const rank = (m: M) => (first.includes(m.name) ? first.indexOf(m.name) : first.length);
  return Object.fromEntries(modules.sort((a, b) => rank(a) - rank(b)).map((m) => [m.name, m]));
}
const all = Object.values(builtIns);

// Every module a config or a source can name. Installed plugins add theirs while running (D30).
export const catalogue: Record<string, DestinationModule<any>> = byName(
  all.flatMap((p) => p.destinations ?? []),
  FIRST.destinations,
);
export const connectors: Record<string, SourceModule<any>> = byName(
  all.flatMap((p) => p.sources ?? []),
  FIRST.sources,
);

// Input events and the exact payloads expected, per module (B39).
export const fixtures: Record<string, Fixture[]> = Object.assign({}, ...all.map((p) => p.fixtures ?? {}));

// The script a module runs on the page, a tool's or a source's, as a file on disk the collector serves (D16, D60).
export const browserParts = new Map<string, string>();
for (const pkg of names) {
  const at = require.resolve(`${pkg}/package.json`);
  const { olanva } = require(at) as { olanva: Manifest };
  for (const m of olanva.modules) if (m.browser) browserParts.set(m.name, join(dirname(at), m.browser));
}
