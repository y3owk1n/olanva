import type { Plugin } from "@fluxwren/plugin-kit";
import { ga4, fixtures as ga4Fixtures } from "./ga4/index.js";
import { googleAds, fixtures as googleAdsFixtures } from "./google-ads/index.js";
import { googleAudiences } from "./google-audiences.js";

// Google: Analytics 4, Ads conversions and Customer Match. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [ga4, googleAds, googleAudiences], fixtures: { "ga4": ga4Fixtures, "google-ads": googleAdsFixtures } };
