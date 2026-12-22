import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DestinationModule, Fixture, Manifest, Plugin } from "@fluxwren/plugin-kit";
import { fluxwren as amplitude } from "@fluxwren/amplitude";
import { fluxwren as bigquery } from "@fluxwren/bigquery";
import { fluxwren as braze } from "@fluxwren/braze";
import { fluxwren as brevo } from "@fluxwren/brevo";
import { fluxwren as clickhouse } from "@fluxwren/clickhouse";
import { fluxwren as customerio } from "@fluxwren/customerio";
import { fluxwren as dittofeed } from "@fluxwren/dittofeed";
import { fluxwren as google } from "@fluxwren/google";
import { fluxwren as hubspot } from "@fluxwren/hubspot";
import { fluxwren as klaviyo } from "@fluxwren/klaviyo";
import { fluxwren as linkedin } from "@fluxwren/linkedin";
import { fluxwren as mailchimp } from "@fluxwren/mailchimp";
import { fluxwren as meta } from "@fluxwren/meta";
import { fluxwren as microsoftAds } from "@fluxwren/microsoft-ads";
import { fluxwren as mixpanel } from "@fluxwren/mixpanel";
import { fluxwren as pinterest } from "@fluxwren/pinterest";
import { fluxwren as postgres } from "@fluxwren/postgres";
import { fluxwren as posthog } from "@fluxwren/posthog";
import { fluxwren as snapchat } from "@fluxwren/snapchat";
import { fluxwren as snowflake } from "@fluxwren/snowflake";
import { fluxwren as tiktok } from "@fluxwren/tiktok";
import { fluxwren as webhook } from "@fluxwren/webhook";

export * from "@fluxwren/plugin-kit";
export type { BrowserPart } from "@fluxwren/plugin-kit/browser";

// The built-in plugins with destinations, each a package under integrations/ made like any
// plugin (D37), by package name.
export const builtIns: Record<string, Plugin> = {
  "@fluxwren/amplitude": amplitude,
  "@fluxwren/bigquery": bigquery,
  "@fluxwren/braze": braze,
  "@fluxwren/brevo": brevo,
  "@fluxwren/clickhouse": clickhouse,
  "@fluxwren/customerio": customerio,
  "@fluxwren/dittofeed": dittofeed,
  "@fluxwren/google": google,
  "@fluxwren/hubspot": hubspot,
  "@fluxwren/klaviyo": klaviyo,
  "@fluxwren/linkedin": linkedin,
  "@fluxwren/mailchimp": mailchimp,
  "@fluxwren/meta": meta,
  "@fluxwren/microsoft-ads": microsoftAds,
  "@fluxwren/mixpanel": mixpanel,
  "@fluxwren/pinterest": pinterest,
  "@fluxwren/postgres": postgres,
  "@fluxwren/posthog": posthog,
  "@fluxwren/snapchat": snapchat,
  "@fluxwren/snowflake": snowflake,
  "@fluxwren/tiktok": tiktok,
  "@fluxwren/webhook": webhook,
};

// The order the console lists them in. One not named here comes last.
const ORDER = ["webhook", "posthog", "mixpanel", "amplitude", "meta", "tiktok", "linkedin", "snapchat", "pinterest", "microsoft-ads", "ga4", "google-ads", "hubspot", "postgres", "clickhouse", "bigquery", "snowflake", "meta-audiences", "google-audiences", "tiktok-audiences", "klaviyo", "customerio", "braze", "mailchimp", "brevo", "dittofeed"];
const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);

// Every module a config can name, by its module name. Plugins add theirs while running (D30).
export const catalogue: Record<string, DestinationModule<any>> = Object.fromEntries(
  Object.values(builtIns)
    .flatMap((p) => (p.destinations ?? []).map((d) => [d.name, d] as const))
    .sort(([a], [b]) => rank(a) - rank(b)),
);

// Input events and the exact payloads expected, per module (B39).
export const fixtures: Record<string, Fixture[]> = Object.assign({}, ...Object.values(builtIns).map((p) => p.fixtures ?? {}));

// A browser part, by module name: the file on disk the collector serves (D16). Built-ins name
// theirs in their manifest, as a plugin does (D30).
export const browserParts = new Map<string, string>();
const require = createRequire(import.meta.url);
for (const pkg of Object.keys(builtIns)) {
  const at = require.resolve(`${pkg}/package.json`);
  const { fluxwren } = require(at) as { fluxwren: Manifest };
  for (const m of fluxwren.modules) if (m.browser) browserParts.set(m.name, join(dirname(at), m.browser));
}
