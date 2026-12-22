import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { DestinationModule, Fixture, Manifest, Plugin } from "@fluxwren/plugin-kit";
import { fluxwren as linkedinPlugin } from "@fluxwren/linkedin";
import { fluxwren as posthogPlugin } from "@fluxwren/posthog";
import { googleAudiences } from "./audiences/google.js";
import { metaAudiences } from "./audiences/meta.js";
import { tiktokAudiences } from "./audiences/tiktok.js";
import { braze } from "./engagement/braze.js";
import { brevo } from "./engagement/brevo.js";
import { customerio } from "./engagement/customerio.js";
import { dittofeed } from "./engagement/dittofeed.js";
import { klaviyo } from "./engagement/klaviyo.js";
import { mailchimp } from "./engagement/mailchimp.js";
import { amplitude, fixtures as amplitudeFixtures } from "./amplitude/index.js";
import { fixtures as ga4Fixtures, ga4 } from "./ga4/index.js";
import { fixtures as googleAdsFixtures, googleAds } from "./google-ads/index.js";
import { fixtures as hubspotFixtures, hubspot } from "./hubspot/index.js";
import { fixtures as metaFixtures, meta } from "./meta/index.js";
import { fixtures as microsoftFixtures, microsoftAds } from "./microsoft-ads/index.js";
import { fixtures as mixpanelFixtures, mixpanel } from "./mixpanel/index.js";
import { fixtures as pinterestFixtures, pinterest } from "./pinterest/index.js";
import { fixtures as snapchatFixtures, snapchat } from "./snapchat/index.js";
import { fixtures as tiktokFixtures, tiktok } from "./tiktok/index.js";
import { fixtures as webhookFixtures, webhook } from "./webhook/index.js";
import { bigquery } from "./warehouse/bigquery/index.js";
import { clickhouse } from "./warehouse/clickhouse/index.js";
import { postgres } from "./warehouse/postgres/index.js";
import { snowflake } from "./warehouse/snowflake/index.js";

export * from "@fluxwren/plugin-kit";
export type { BrowserPart } from "@fluxwren/plugin-kit/browser";

// The built-in plugins with destinations, each a package under integrations/ made like any
// plugin (D37), by package name.
export const builtIns: Record<string, Plugin> = { "@fluxwren/linkedin": linkedinPlugin, "@fluxwren/posthog": posthogPlugin };
const builtIn = Object.fromEntries(Object.values(builtIns).flatMap((p) => (p.destinations ?? []).map((d) => [d.name, d] as const)));

// A browser part, by module name: the file on disk the collector serves (D16). Built-ins name
// theirs in their manifest, as a plugin does (D30).
export const browserParts = new Map<string, string>();
const require = createRequire(import.meta.url);
for (const pkg of Object.keys(builtIns)) {
  const at = require.resolve(`${pkg}/package.json`);
  const { fluxwren } = require(at) as { fluxwren: Manifest };
  for (const m of fluxwren.modules) if (m.browser) browserParts.set(m.name, join(dirname(at), m.browser));
}

// Every module a config can name, by its module name. Plugins add theirs at start (D30).
export const catalogue: Record<string, DestinationModule<any>> = {
  [webhook.name]: webhook,
  posthog: builtIn["posthog"]!,
  [mixpanel.name]: mixpanel,
  [amplitude.name]: amplitude,
  [meta.name]: meta,
  [tiktok.name]: tiktok,
  linkedin: builtIn["linkedin"]!,
  [snapchat.name]: snapchat,
  [pinterest.name]: pinterest,
  [microsoftAds.name]: microsoftAds,
  [ga4.name]: ga4,
  [googleAds.name]: googleAds,
  [hubspot.name]: hubspot,
  [postgres.name]: postgres,
  [clickhouse.name]: clickhouse,
  [bigquery.name]: bigquery,
  [snowflake.name]: snowflake,
  [metaAudiences.name]: metaAudiences,
  [googleAudiences.name]: googleAudiences,
  [tiktokAudiences.name]: tiktokAudiences,
  [klaviyo.name]: klaviyo,
  [customerio.name]: customerio,
  [braze.name]: braze,
  [mailchimp.name]: mailchimp,
  [brevo.name]: brevo,
  [dittofeed.name]: dittofeed,
};

// Input events and the exact payloads expected, per module (B39).
export const fixtures: Record<string, Fixture[]> = {
  ...Object.assign({}, ...Object.values(builtIns).map((p) => p.fixtures ?? {})),
  webhook: webhookFixtures,
  mixpanel: mixpanelFixtures,
  meta: metaFixtures,
  tiktok: tiktokFixtures,
  snapchat: snapchatFixtures,
  pinterest: pinterestFixtures,
  "microsoft-ads": microsoftFixtures,
  amplitude: amplitudeFixtures,
  ga4: ga4Fixtures,
  "google-ads": googleAdsFixtures,
  hubspot: hubspotFixtures,
};
