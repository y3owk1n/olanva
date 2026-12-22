import type { Plugin } from "@olanva/plugin-kit";
import { snapchat, fixtures as snapchatFixtures } from "./snapchat/index.js";

// Snapchat Conversions API. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [snapchat], fixtures: { "snapchat": snapchatFixtures } };
