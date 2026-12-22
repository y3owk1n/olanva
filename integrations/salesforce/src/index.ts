import type { Plugin } from "@fluxwren/plugin-kit";
import { salesforce } from "./salesforce/index.js";

// Salesforce leads and contacts, read on a schedule. A built-in, made the same way as any plugin (D37).
export const fluxwren: Plugin = { sources: [salesforce] };
