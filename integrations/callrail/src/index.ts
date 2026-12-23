import { z } from "zod";
import { defineSource, eventSetting, hmac, same, text, type Plugin, type SourceEvent } from "@olanva/plugin-kit";

// Calls as leads. From CallRail's API pages (apidocs.callrail.com, Webhooks and Retrieving a Single Call, read
// 2026-12-23). Not verified against a live account.
const settings = z.object({
  event: eventSetting("Lead Created", "A first call counts as"),
  every: z.boolean().default(false).meta({
    title: "Count every call",
    description: "Off, only someone's first call counts, as most calls after it are the same lead.",
  }),
  good: eventSetting("Lead Qualified", "A call you mark a good lead counts as"),
});
type Call = Record<string, unknown>;

const callrail = defineSource({
  name: "callrail",
  title: "CallRail",
  kind: "webhook",
  about: "Adds each new caller as a lead, with the ad or page that brought them",
  settings,
  secrets: ["signingKey"],
  guide: [
    "In CallRail, open Settings, Integrations, Webhooks for the company. Copy the signing key at the bottom.",
    "Connect here first. The next page shows this source's address.",
    "Back in CallRail, paste the address under Post-Call and under Call Modified, and save.",
    "A call shows here up to 20 minutes after it ends. CallRail doesn't send again what didn't arrive.",
  ],
  verify(h, _s, secrets) {
    const key = secrets["signingKey"];
    if (!key) return "no signing key saved";
    const sent = h.header("signature-256");
    if (!sent) return "unsigned";
    return same(sent, hmac(key, h.raw, "base64")) ? undefined : "bad signature";
  },
  hook(h, s) {
    let c: Call;
    try {
      c = JSON.parse(h.body) as Call;
    } catch {
      return { rejected: "body is not JSON" };
    }
    const id = text(c["resource_id"]) ?? text(c["id"]);
    const phone = text(c["customer_phone_number"]);
    if (!id) return { rejected: "a call with no id" };
    if (c["direction"] === "outbound") return { ignored: "a call you made" };
    if (!phone || !/\d{6}/.test(phone)) return { ignored: "a caller who hid their number" };
    const good = c["lead_status"] === "good_lead";
    const counts = s.every || c["first_call"] === true;
    if (!counts && !good) return { ignored: "someone who called before" };
    if (c["lead_status"] === "not_a_lead") return { ignored: "marked not a lead" };
    const at = Date.parse(String(c["start_time"] ?? ""));
    const when = Number.isNaN(at) ? undefined : at;
    const name = text(c["customer_name"]);
    const traits = { phone, ...(name && !/^[\d+() -]+$/.test(name) && { name }) };
    const campaign = Object.fromEntries(
      Object.entries({
        source: text(c["utm_source"]) ?? text(c["source"]),
        medium: text(c["utm_medium"]) ?? text(c["medium"]),
        name: text(c["utm_campaign"]) ?? text(c["campaign"]),
      }).filter(([, v]) => v),
    );
    const [landing, referrer] = [text(c["landing_page_url"]), text(c["referring_url"])];
    const page = landing && URL.canParse(landing) ? { url: landing, ...(referrer && { referrer }) } : undefined;
    const clicks = Object.fromEntries(
      (["gclid", "fbclid", "msclkid"] as const).flatMap((k) => (text(c[k]) ? [[k, text(c[k])!]] : [])),
    );
    const context = {
      traits,
      arrived: true,
      ...(Object.keys(campaign).length && { campaign }),
      ...(page && { page }),
      ...(Object.keys(clicks).length &&
        when && { clickIds: clicks, clickSeen: Object.fromEntries(Object.keys(clicks).map((k) => [k, when])) }),
    };
    const properties = {
      form: "Phone call",
      ...(typeof c["duration"] === "number" && { duration: c["duration"] }),
      ...(typeof c["answered"] === "boolean" && { answered: c["answered"] }),
    };
    const events: SourceEvent[] = [];
    if (counts)
      events.push({
        type: "track",
        event: s.event,
        dedupKey: id,
        ...(when && { timestamp: new Date(when).toISOString() }),
        properties,
        context,
      });
    if (good) events.push({ type: "track", event: s.good, dedupKey: `${id}:good`, properties, context: { traits } });
    return { events };
  },
});

export const olanva: Plugin = { sources: [callrail] };
