import type { Plugin } from "@olanva/plugin-kit";
import { ga4, fixtures as ga4Fixtures } from "./ga4/index.js";
import { googleAds, fixtures as googleAdsFixtures } from "./google-ads/index.js";
import { googleAudiences } from "./google-audiences.js";
import { googleLeadForms } from "./google-lead-forms.js";
import { googleSpend } from "./google-spend.js";

// Google: Analytics 4, Ads conversions, Customer Match, what the ads cost, and the leads of forms in them. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [ga4, googleAds, googleAudiences],
  sources: [googleSpend, googleLeadForms],
  fixtures: { ga4: ga4Fixtures, "google-ads": googleAdsFixtures },
};
