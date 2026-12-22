import type { Plugin } from "@fluxwren/plugin-kit";
import { brevo } from "./brevo.js";

// Brevo: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { destinations: [brevo] };
