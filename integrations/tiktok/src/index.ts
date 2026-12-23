import type { Plugin } from "@olanva/plugin-kit";
import { tiktok, fixtures as tiktokFixtures } from "./tiktok/index.js";
import { tiktokAudiences } from "./tiktok-audiences.js";
import { tiktokSpend } from "./tiktok-spend.js";

// TikTok: the Events API and Pixel, custom audiences, and what the ads cost. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [tiktok, tiktokAudiences],
  sources: [tiktokSpend],
  fixtures: { tiktok: tiktokFixtures },
};
