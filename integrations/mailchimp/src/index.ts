import type { Plugin } from "@olanva/plugin-kit";
import { mailchimp } from "./mailchimp.js";

// Mailchimp: audiences, traits and chosen events. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { destinations: [mailchimp] };
