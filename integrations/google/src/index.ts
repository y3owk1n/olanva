import type { Plugin } from "@fluxwren/plugin-kit";
import { ga4, fixtures as ga4Fixtures } from "./ga4/index.js";
import { googleAds, fixtures as googleAdsFixtures } from "./google-ads/index.js";
import { googleAudiences } from "./google-audiences.js";
import { googleSpend } from "./google-spend.js";

// Google: Analytics 4, Ads conversions, Customer Match, and what the ads cost. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [ga4, googleAds, googleAudiences], sources: [googleSpend], fixtures: { "ga4": ga4Fixtures, "google-ads": googleAdsFixtures } };
