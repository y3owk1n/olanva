import { z } from "zod";
import { defineSource, eventSetting, same, text } from "@olanva/plugin-kit";

// Leads from the form inside a Google ad, which never come to the site. From Google's lead form webhook page
// (developers.google.com/google-ads/webhook/docs/implementation, read 2026-12-23). Not verified against a live form.
const settings = z.object({
  event: eventSetting("Lead Created"),
  told: z
    .boolean()
    .default(false)
    .meta({ title: "My form's privacy notice says my ad tools hear how a lead turned out" }),
});
type Lead = {
  lead_id?: unknown;
  user_column_data?: { column_id?: string; string_value?: unknown }[];
  form_id?: unknown;
  campaign_id?: unknown;
  google_key?: unknown;
  is_test?: unknown;
  gcl_id?: unknown;
  lead_submit_time?: unknown;
};
const TRAITS: Record<string, string> = {
  EMAIL: "email",
  WORK_EMAIL: "email",
  PHONE_NUMBER: "phone",
  WORK_PHONE: "phone",
  FIRST_NAME: "firstName",
  LAST_NAME: "lastName",
  COMPANY_NAME: "company",
};

const read = (body: string): Lead | undefined => {
  try {
    return JSON.parse(body) as Lead;
  } catch {
    return undefined;
  }
};

export const googleLeadForms = defineSource({
  name: "google-lead-forms",
  title: "Google Ads lead forms",
  kind: "webhook",
  about: "Adds each person who sends the form in your Google ad, with its campaign",
  settings,
  secrets: ["key"],
  guide: [
    "Make up a key, any long word of up to 50 letters. You type the same one in both places.",
    "Connect here first. The next page shows this source's address.",
    "In Google Ads, open the lead form, then Lead delivery option, Webhook integration. Paste the address and the key, and send test data.",
    "Connect Google Ads spend too, and each campaign goes by its name.",
  ],
  // Google signs nothing. The key it was given is in the body.
  verify(h, _s, secrets) {
    const key = secrets["key"];
    if (!key) return "no key saved";
    const sent = text(read(h.body)?.google_key);
    if (!sent) return "unsigned";
    return same(sent, key) ? undefined : "bad signature";
  },
  hook(h, s) {
    const lead = read(h.body);
    const id = text(lead?.lead_id);
    if (!lead || !id) return { rejected: "a lead with no id" };
    if (lead.is_test === true) return { ignored: "a test lead" };
    const traits: Record<string, string> = {};
    for (const c of Array.isArray(lead.user_column_data) ? lead.user_column_data : []) {
      const [as, v] = [TRAITS[c.column_id ?? ""], text(c.string_value)];
      if (as && v) traits[as] ??= v;
      if (c.column_id === "FULL_NAME" && v)
        [traits["firstName"], traits["lastName"]] = [v.split(" ")[0]!, v.split(" ").slice(1).join(" ") || v];
    }
    if (!traits["email"] && !traits["phone"]) return { rejected: "a lead with no email or phone" };
    const at = Date.parse(String(lead.lead_submit_time ?? ""));
    const when = Number.isNaN(at) ? Date.now() : at;
    const [click, campaign] = [text(lead.gcl_id), text(lead.campaign_id)];
    return {
      events: [
        {
          type: "track",
          event: s.event,
          dedupKey: id,
          timestamp: new Date(when).toISOString(),
          ...(campaign && { ad: { platform: "google", campaign } }),
          ...(s.told && { consent: [{ purpose: "marketing", granted: true, at: new Date(when).toISOString() }] }),
          properties: { form: "Google Ads", ...(text(lead.form_id) && { form_id: text(lead.form_id) }) },
          context: {
            traits,
            arrived: true,
            campaign: { source: "google", medium: "cpc" },
            ...(click && { clickIds: { gclid: click }, clickSeen: { gclid: when } }),
          },
        },
      ],
    };
  },
});
