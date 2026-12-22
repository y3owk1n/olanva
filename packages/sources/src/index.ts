import type { SourceModule } from "@olanva/plugin-kit";
import { olanva as google } from "@olanva/google";
import { olanva as hubspot } from "@olanva/hubspot";
import { olanva as linkedin } from "@olanva/linkedin";
import { olanva as meta } from "@olanva/meta";
import { olanva as pipedrive } from "@olanva/pipedrive";
import { olanva as salesforce } from "@olanva/salesforce";
import { olanva as shopify } from "@olanva/shopify";
import { olanva as stripe } from "@olanva/stripe";
import { olanva as tiktok } from "@olanva/tiktok";
import { olanva as webhook } from "@olanva/webhook";
import { olanva as woocommerce } from "@olanva/woocommerce";

export * from "@olanva/plugin-kit";

// Every source connector, by name (D27), from the built-in plugins that have sources (D37), in
// the order the console lists them.
export const connectors: Record<string, SourceModule<any>> = Object.fromEntries(
  [webhook, shopify, woocommerce, stripe, hubspot, salesforce, pipedrive, meta, google, linkedin, tiktok].flatMap((p) => (p.sources ?? []).map((s) => [s.name, s] as const)),
);
export { BASES, importSpec, parseCsv, readingOf, rowEvent, type ImportSpec, type RowIssue } from "./csv.js";
export { CHANNEL, costSpec, PLATFORMS, readCosts, spread, type CostFile, type CostRole, type CostRow, type CostSpec } from "./costs.js";
export { amountOf, dayOrderOf, decimalOf, momentOf, type DayOrder } from "./reading.js";
