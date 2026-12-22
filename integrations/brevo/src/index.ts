import type { Plugin } from "@olanva/plugin-kit";
import { brevo } from "./brevo.js";

// Brevo: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [brevo] };
