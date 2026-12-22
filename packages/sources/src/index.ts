import type { SourceModule } from "@fluxwren/plugin-kit";
import { fluxwren as google } from "@fluxwren/google";
import { fluxwren as hubspot } from "@fluxwren/hubspot";
import { fluxwren as linkedin } from "@fluxwren/linkedin";
import { fluxwren as meta } from "@fluxwren/meta";
import { fluxwren as pipedrive } from "@fluxwren/pipedrive";
import { fluxwren as salesforce } from "@fluxwren/salesforce";
import { fluxwren as shopify } from "@fluxwren/shopify";
import { fluxwren as stripe } from "@fluxwren/stripe";
import { fluxwren as tiktok } from "@fluxwren/tiktok";
import { fluxwren as webhook } from "@fluxwren/webhook";
import { fluxwren as woocommerce } from "@fluxwren/woocommerce";

export * from "@fluxwren/plugin-kit";

// Every source connector, by name (D27), from the built-in plugins that have sources (D37), in
// the order the console lists them.
export const connectors: Record<string, SourceModule<any>> = Object.fromEntries(
  [webhook, shopify, woocommerce, stripe, hubspot, salesforce, pipedrive, meta, google, linkedin, tiktok].flatMap((p) => (p.sources ?? []).map((s) => [s.name, s] as const)),
);
export { BASES, importSpec, parseCsv, readingOf, rowEvent, type ImportSpec, type RowIssue } from "./csv.js";
export { CHANNEL, costSpec, PLATFORMS, readCosts, spread, type CostFile, type CostRole, type CostRow, type CostSpec } from "./costs.js";
export { amountOf, dayOrderOf, decimalOf, momentOf, type DayOrder } from "./reading.js";
