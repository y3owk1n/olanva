import type { Plugin } from "@olanva/plugin-kit";
import { pipedrive } from "./pipedrive/index.js";

// Pipedrive people and won deals, pulled on a schedule. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { sources: [pipedrive] };
