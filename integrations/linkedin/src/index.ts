import type { Plugin } from "@fluxwren/plugin-kit";
import { linkedin, fixtures as linkedinFixtures } from "./linkedin/index.js";

// LinkedIn Conversions API. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [linkedin], fixtures: { "linkedin": linkedinFixtures } };
