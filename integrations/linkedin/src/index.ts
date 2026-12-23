import type { Plugin } from "@olanva/plugin-kit";
import { linkedin, fixtures as linkedinFixtures } from "./linkedin/index.js";
import { linkedinSpend } from "./linkedin-spend.js";

// LinkedIn: the Conversions API, and what the ads cost. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = {
  destinations: [linkedin],
  sources: [linkedinSpend],
  fixtures: { linkedin: linkedinFixtures },
};
