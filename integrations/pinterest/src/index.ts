import type { Plugin } from "@olanva/plugin-kit";
import { pinterest, fixtures as pinterestFixtures } from "./pinterest/index.js";
import { pinterestSpend } from "./pinterest-spend.js";

// Pinterest Conversions API, and what the ads cost. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [pinterest],
  sources: [pinterestSpend],
  fixtures: { pinterest: pinterestFixtures },
};
