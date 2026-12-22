import type { Plugin } from "@fluxwren/plugin-kit";
import { dittofeed } from "./dittofeed.js";

// Dittofeed: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [dittofeed] };
