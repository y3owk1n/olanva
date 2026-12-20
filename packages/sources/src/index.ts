import type { SourceModule } from "./module.js";
import { hubspot } from "./hubspot/index.js";
import { shopify } from "./shopify/index.js";
import { stripe } from "./stripe/index.js";
import { signedWebhook } from "./webhook/index.js";

export * from "./module.js";
export { hmac } from "./sign.js";

// Every source connector, by name (D27).
export const connectors: Record<string, SourceModule<any>> = { "signed-webhook": signedWebhook, shopify, stripe, hubspot };
export { BASES, importSpec, parseCsv, rowEvent, type ImportSpec, type RowIssue } from "./csv.js";
