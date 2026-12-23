import type { Plugin } from "@olanva/plugin-kit";
import { snapchat, fixtures as snapchatFixtures } from "./snapchat/index.js";
import { snapchatSpend } from "./snapchat-spend.js";

// Snapchat Conversions API, and what the ads cost. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [snapchat],
  sources: [snapchatSpend],
  fixtures: { snapchat: snapchatFixtures },
};
