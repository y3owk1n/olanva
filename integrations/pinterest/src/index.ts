import type { Plugin } from "@fluxwren/plugin-kit";
import { pinterest, fixtures as pinterestFixtures } from "./pinterest/index.js";

// Pinterest Conversions API. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [pinterest], fixtures: { "pinterest": pinterestFixtures } };
