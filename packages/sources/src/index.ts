import type { SourceModule } from "@fluxwren/plugin-kit";
import { fluxwren as pipedrivePlugin } from "@fluxwren/pipedrive";
import { hubspot } from "./hubspot/index.js";
import { salesforce } from "./salesforce/index.js";
import { shopify } from "./shopify/index.js";
import { stripe } from "./stripe/index.js";
import { signedWebhook } from "./webhook/index.js";
import { woocommerce } from "./woocommerce/index.js";

export * from "@fluxwren/plugin-kit";

// The built-in plugins with sources, each a package under integrations/ (D37).
const pipedrive = pipedrivePlugin.sources![0]!;

// Every source connector, by name (D27).
export const connectors: Record<string, SourceModule<any>> = { "signed-webhook": signedWebhook, shopify, woocommerce, stripe, hubspot, salesforce, pipedrive };
export { BASES, importSpec, parseCsv, rowEvent, type ImportSpec, type RowIssue } from "./csv.js";
