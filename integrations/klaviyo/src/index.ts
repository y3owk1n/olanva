import type { Plugin } from "@fluxwren/plugin-kit";
import { klaviyo } from "./klaviyo.js";

// Klaviyo: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [klaviyo] };
