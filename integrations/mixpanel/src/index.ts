import type { Plugin } from "@fluxwren/plugin-kit";
import { mixpanel, fixtures as mixpanelFixtures } from "./mixpanel/index.js";

// Mixpanel product analytics, from the server or the page. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [mixpanel], fixtures: { "mixpanel": mixpanelFixtures } };
