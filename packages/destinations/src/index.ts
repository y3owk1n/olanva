import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DestinationModule, Fixture, Manifest, Plugin } from "@olanva/plugin-kit";
import { olanva as amplitude } from "@olanva/amplitude";
import { olanva as bigquery } from "@olanva/bigquery";
import { olanva as braze } from "@olanva/braze";
import { olanva as brevo } from "@olanva/brevo";
import { olanva as chatgpt } from "@olanva/chatgpt";
import { olanva as clickhouse } from "@olanva/clickhouse";
import { olanva as customerio } from "@olanva/customerio";
import { olanva as dittofeed } from "@olanva/dittofeed";
import { olanva as google } from "@olanva/google";
import { olanva as hubspot } from "@olanva/hubspot";
import { olanva as klaviyo } from "@olanva/klaviyo";
import { olanva as linkedin } from "@olanva/linkedin";
import { olanva as mailchimp } from "@olanva/mailchimp";
import { olanva as meta } from "@olanva/meta";
import { olanva as microsoftAds } from "@olanva/microsoft-ads";
import { olanva as mixpanel } from "@olanva/mixpanel";
import { olanva as pinterest } from "@olanva/pinterest";
import { olanva as postgres } from "@olanva/postgres";
import { olanva as posthog } from "@olanva/posthog";
import { olanva as reddit } from "@olanva/reddit";
import { olanva as snapchat } from "@olanva/snapchat";
import { olanva as snowflake } from "@olanva/snowflake";
import { olanva as tiktok } from "@olanva/tiktok";
import { olanva as webhook } from "@olanva/webhook";
import { olanva as whatsapp } from "@olanva/whatsapp";

export * from "@olanva/plugin-kit";
export type { BrowserPart } from "@olanva/plugin-kit/browser";

// The built-in plugins with destinations, each a package under integrations/ made like any
// plugin (D37), by package name.
export const builtIns: Record<string, Plugin> = {
  "@olanva/amplitude": amplitude,
  "@olanva/bigquery": bigquery,
  "@olanva/braze": braze,
  "@olanva/brevo": brevo,
  "@olanva/chatgpt": chatgpt,
  "@olanva/clickhouse": clickhouse,
  "@olanva/customerio": customerio,
  "@olanva/dittofeed": dittofeed,
  "@olanva/google": google,
  "@olanva/hubspot": hubspot,
  "@olanva/klaviyo": klaviyo,
  "@olanva/linkedin": linkedin,
  "@olanva/mailchimp": mailchimp,
  "@olanva/meta": meta,
  "@olanva/microsoft-ads": microsoftAds,
  "@olanva/mixpanel": mixpanel,
  "@olanva/pinterest": pinterest,
  "@olanva/reddit": reddit,
  "@olanva/postgres": postgres,
  "@olanva/posthog": posthog,
  "@olanva/snapchat": snapchat,
  "@olanva/snowflake": snowflake,
  "@olanva/tiktok": tiktok,
  "@olanva/webhook": webhook,
  "@olanva/whatsapp": whatsapp,
};

// The order the console lists them in. One not named here comes last.
const ORDER = [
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
];
const rank = (name: string) => (ORDER.includes(name) ? ORDER.indexOf(name) : ORDER.length);

// Every module a config can name, by its module name. Plugins add theirs while running (D30).
export const catalogue: Record<string, DestinationModule<any>> = Object.fromEntries(
  Object.values(builtIns)
    .flatMap((p) => (p.destinations ?? []).map((d) => [d.name, d] as const))
    .sort(([a], [b]) => rank(a) - rank(b)),
);

// Input events and the exact payloads expected, per module (B39).
export const fixtures: Record<string, Fixture[]> = Object.assign(
  {},
  ...Object.values(builtIns).map((p) => p.fixtures ?? {}),
);

// A browser part, by module name: the file on disk the collector serves (D16). A plugin's page
// sources are here too (D60). Built-ins name
// theirs in their manifest, as a plugin does (D30).
export const browserParts = new Map<string, string>();
const require = createRequire(import.meta.url);
for (const pkg of Object.keys(builtIns)) {
  const at = require.resolve(`${pkg}/package.json`);
  const { olanva } = require(at) as { olanva: Manifest };
  for (const m of olanva.modules)
    if (m.kind === "destination" && m.browser) browserParts.set(m.name, join(dirname(at), m.browser));
}
