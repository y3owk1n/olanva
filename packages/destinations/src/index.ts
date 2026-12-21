import type { DestinationModule } from "./module.js";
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
import { fixtures as linkedinFixtures, linkedin } from "./linkedin/index.js";
import { fixtures as metaFixtures, meta } from "./meta/index.js";
import { fixtures as microsoftFixtures, microsoftAds } from "./microsoft-ads/index.js";
import { fixtures as mixpanelFixtures, mixpanel } from "./mixpanel/index.js";
import { fixtures as posthogFixtures, posthog } from "./posthog/index.js";
import { fixtures as pinterestFixtures, pinterest } from "./pinterest/index.js";
import { fixtures as snapchatFixtures, snapchat } from "./snapchat/index.js";
import { fixtures as tiktokFixtures, tiktok } from "./tiktok/index.js";
import { fixtures as webhookFixtures, webhook } from "./webhook/index.js";
import { bigquery } from "./warehouse/bigquery/index.js";
import { clickhouse } from "./warehouse/clickhouse/index.js";
import { postgres } from "./warehouse/postgres/index.js";
import { snowflake } from "./warehouse/snowflake/index.js";

export * from "./module.js";
export * from "./pii.js";
export { e164, prepare, type Prepared } from "./prepare.js";
export type { BrowserPart } from "./browser-part.js";
export * from "./warehouse/rows.js";

// A plugin's browser part, by module name: the file on disk the collector serves (D30).
export const browserParts = new Map<string, string>();

// Every module a config can name, by its module name. Plugins add theirs at start (D30).
export const catalogue: Record<string, DestinationModule<any>> = {
  [webhook.name]: webhook,
  [posthog.name]: posthog,
  [mixpanel.name]: mixpanel,
  [amplitude.name]: amplitude,
  [meta.name]: meta,
  [tiktok.name]: tiktok,
  [linkedin.name]: linkedin,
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
export type Fixture = { name: string; settings: unknown; event: Record<string, unknown>; expected: unknown; country?: string };
export const fixtures: Record<string, Fixture[]> = {
  webhook: webhookFixtures,
  posthog: posthogFixtures,
  mixpanel: mixpanelFixtures,
  meta: metaFixtures,
  tiktok: tiktokFixtures,
  linkedin: linkedinFixtures,
  snapchat: snapchatFixtures,
  pinterest: pinterestFixtures,
  "microsoft-ads": microsoftFixtures,
  amplitude: amplitudeFixtures,
  ga4: ga4Fixtures,
  "google-ads": googleAdsFixtures,
  hubspot: hubspotFixtures,
};
