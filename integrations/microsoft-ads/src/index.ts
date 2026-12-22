import type { Plugin } from "@olanva/plugin-kit";
import { microsoftAds, fixtures as microsoftAdsFixtures } from "./microsoft-ads/index.js";

// Microsoft Advertising conversions. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [microsoftAds], fixtures: { "microsoft-ads": microsoftAdsFixtures } };
