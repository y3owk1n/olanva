import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Manifest, Plugin, SourceModule } from "@olanva/plugin-kit";
import { olanva as calcom } from "@olanva/calcom";
import { olanva as calendly } from "@olanva/calendly";
import { olanva as callrail } from "@olanva/callrail";
import { olanva as chatgpt } from "@olanva/chatgpt";
import { olanva as consentBanner } from "@olanva/consent-banner";
import { olanva as gohighlevel } from "@olanva/gohighlevel";
import { olanva as google } from "@olanva/google";
import { olanva as howHeard } from "@olanva/how-heard";
import { olanva as hubspot } from "@olanva/hubspot";
import { olanva as linkedin } from "@olanva/linkedin";
import { olanva as meta } from "@olanva/meta";
import { olanva as pinterest } from "@olanva/pinterest";
import { olanva as pipedrive } from "@olanva/pipedrive";
import { olanva as salesforce } from "@olanva/salesforce";
import { olanva as shopify } from "@olanva/shopify";
import { olanva as snapchat } from "@olanva/snapchat";
import { olanva as stripe } from "@olanva/stripe";
import { olanva as tally } from "@olanva/tally";
import { olanva as tiktok } from "@olanva/tiktok";
import { olanva as typeform } from "@olanva/typeform";
import { olanva as webhook } from "@olanva/webhook";
import { olanva as whatsapp } from "@olanva/whatsapp";
import { olanva as woocommerce } from "@olanva/woocommerce";
import { olanva as wordpressForms } from "@olanva/wordpress-forms";

export * from "@olanva/plugin-kit";

// By package name, as the destinations' are.
export const sourcePlugins: Record<string, Plugin> = {
  "@olanva/webhook": webhook,
  "@olanva/shopify": shopify,
  "@olanva/woocommerce": woocommerce,
  "@olanva/stripe": stripe,
  "@olanva/hubspot": hubspot,
  "@olanva/salesforce": salesforce,
  "@olanva/pipedrive": pipedrive,
  "@olanva/gohighlevel": gohighlevel,
  "@olanva/meta": meta,
  "@olanva/google": google,
  "@olanva/linkedin": linkedin,
  "@olanva/tiktok": tiktok,
  "@olanva/snapchat": snapchat,
  "@olanva/pinterest": pinterest,
  "@olanva/chatgpt": chatgpt,
  "@olanva/calendly": calendly,
  "@olanva/calcom": calcom,
  "@olanva/typeform": typeform,
  "@olanva/tally": tally,
  "@olanva/wordpress-forms": wordpressForms,
  "@olanva/callrail": callrail,
  "@olanva/whatsapp": whatsapp,
  "@olanva/how-heard": howHeard,
  "@olanva/consent-banner": consentBanner,
};

// Every source connector, by name (D27), from the built-in plugins that have sources (D37), in
// the order the console lists them.
export const connectors: Record<string, SourceModule<any>> = Object.fromEntries(
  Object.values(sourcePlugins).flatMap((p) => (p.sources ?? []).map((s) => [s.name, s] as const)),
);

// The script of each built-in that runs on the page (D60), as a file on disk.
export const pageParts = new Map<string, string>();
const require = createRequire(import.meta.url);
for (const pkg of Object.keys(sourcePlugins)) {
  const at = require.resolve(`${pkg}/package.json`);
  const { olanva } = require(at) as { olanva: Manifest };
  for (const m of olanva.modules)
    if (m.kind === "source" && m.browser) pageParts.set(m.name, join(dirname(at), m.browser));
}
export { BASES, importSpec, parseCsv, readingOf, rowEvent, type ImportSpec, type RowIssue } from "./csv.js";
export {
  channelOfAds,
  costSpec,
  PLATFORMS,
  readCosts,
  spread,
  type CostFile,
  type CostRole,
  type CostRow,
  type CostSpec,
} from "./costs.js";
export { amountOf, dayOrderOf, decimalOf, momentOf, type DayOrder } from "./reading.js";
