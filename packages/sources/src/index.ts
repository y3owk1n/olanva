import type { SourceModule } from "./module.js";
import { hubspot } from "./hubspot/index.js";
import { pipedrive } from "./pipedrive/index.js";
import { salesforce } from "./salesforce/index.js";
import { shopify } from "./shopify/index.js";
import { stripe } from "./stripe/index.js";
import { signedWebhook } from "./webhook/index.js";
import { woocommerce } from "./woocommerce/index.js";

export * from "./module.js";
export { hmac } from "./sign.js";

// Every source connector, by name (D27).
export const connectors: Record<string, SourceModule<any>> = { "signed-webhook": signedWebhook, shopify, woocommerce, stripe, hubspot, salesforce, pipedrive };
export { BASES, importSpec, parseCsv, rowEvent, type ImportSpec, type RowIssue } from "./csv.js";
