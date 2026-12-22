import type { Plugin } from "@olanva/plugin-kit";
import { salesforce } from "./salesforce/index.js";

// Salesforce leads and contacts, read on a schedule. A built-in, made the same way as any plugin (D37).
export const olanva: Plugin = { sources: [salesforce] };
