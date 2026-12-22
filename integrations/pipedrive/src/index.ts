import type { Plugin } from "@fluxwren/plugin-kit";
import { pipedrive } from "./pipedrive/index.js";

// Pipedrive people and won deals, pulled on a schedule. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { sources: [pipedrive] };
