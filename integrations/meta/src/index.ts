import type { Plugin } from "@olanva/plugin-kit";
import { meta, fixtures as metaFixtures } from "./meta/index.js";
import { metaAudiences } from "./meta-audiences.js";
import { metaSpend } from "./meta-spend.js";

// Meta: the Conversions API and Pixel, custom audiences, and what the ads cost. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [meta, metaAudiences],
  sources: [metaSpend],
  fixtures: { meta: metaFixtures },
};
