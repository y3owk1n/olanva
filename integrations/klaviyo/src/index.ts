import type { Plugin } from "@olanva/plugin-kit";
import { klaviyo } from "./klaviyo.js";

// Klaviyo: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [klaviyo] };
