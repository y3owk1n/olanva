import type { Plugin } from "@fluxwren/plugin-kit";
import { tiktok, fixtures as tiktokFixtures } from "./tiktok/index.js";
import { tiktokAudiences } from "./tiktok-audiences.js";

// TikTok: the Events API and Pixel, and custom audiences. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [tiktok, tiktokAudiences], fixtures: { "tiktok": tiktokFixtures } };
