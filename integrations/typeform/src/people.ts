import { z } from "zod";
import { defineSource, eventSetting, hmac, same, text } from "@olanva/plugin-kit";

// Who sent a form, which Typeform's embed doesn't say on the page. From Typeform's webhook pages
// (typeform.com/developers/webhooks, read 2026-12-23). Not verified against a live form.
const settings = z.object({
  event: eventSetting("Lead Created"),
  form: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .meta({ title: "Only this form", description: "Optional. Its id, the letters after /to/ in its link." }),
});
type Answer = { type?: string; field?: { ref?: string }; email?: unknown; phone_number?: unknown; text?: unknown };

export const typeformPeople = defineSource({
  name: "typeform-people",
  title: "Typeform, who answered",
  kind: "webhook",
  about: "Adds the email and phone of each person who sends a form, on your site or not",
  settings,
  secrets: ["signingSecret"],
  guide: [
    "Make up a secret, any long word. You type the same one in both places.",
    "Connect here first. The next page shows this source's address.",
    "In Typeform, open your form, then Connect, Webhooks, and add one with that address. Edit it to type the secret, and turn it on. Each form needs its own.",
    "Only an email or a phone question says who it was. Other answers aren't kept.",
    "With Typeform connected too, a form sent on your site is the same lead, with the visit that brought it. Pick the same event for both.",
  ],
  verify(h, _s, secrets) {
    const secret = secrets["signingSecret"];
    if (!secret) return "no secret saved";
    const sent = h.header("typeform-signature");
    if (!sent) return "unsigned";
    return same(sent, `sha256=${hmac(secret, h.raw, "base64")}`) ? undefined : "bad signature";
  },
  hook(h, s) {
    let body: {
      event_type?: string;
      form_response?: {
        form_id?: unknown;
        token?: unknown;
        submitted_at?: unknown;
        hidden?: Record<string, unknown>;
        definition?: { title?: unknown };
        answers?: Answer[];
      };
    };
    try {
      body = JSON.parse(h.body);
    } catch {
      return { rejected: "body is not JSON" };
    }
    const r = body.form_response;
    if (body.event_type !== "form_response" || !r) return { ignored: "not a sent form" };
    if (s.form && r.form_id !== s.form) return { ignored: "another form" };
    const token = text(r.token);
    if (!token) return { rejected: "a response with no id" };
    const answers = Array.isArray(r.answers) ? r.answers : [];
    const email = answers.map((a) => (a.type === "email" ? text(a.email) : undefined)).find(Boolean);
    const phone = answers.map((a) => (a.type === "phone_number" ? text(a.phone_number) : undefined)).find(Boolean);
    const traits = { ...(email && { email }), ...(phone && { phone }) };
    if (!email && !phone) return { ignored: "nothing in it says who it was" };
    // A form can be given the campaign in its link, as hidden fields.
    const utm = (k: string) => text(r.hidden?.[`utm_${k}`]);
    const campaign = Object.fromEntries(
      Object.entries({
        source: utm("source"),
        medium: utm("medium"),
        name: utm("campaign"),
        term: utm("term"),
        content: utm("content"),
      }).filter(([, v]) => v),
    );
    const at = Date.parse(String(r.submitted_at ?? ""));
    return {
      events: [
        {
          type: "track",
          event: s.event,
          dedupKey: token,
          shared: true,
          ...(!Number.isNaN(at) && { timestamp: new Date(at).toISOString() }),
          properties: {
            form: text(r.definition?.title) ?? "Typeform",
            ...(text(r.form_id) && { form_id: text(r.form_id) }),
          },
          context: { traits, ...(Object.keys(campaign).length && { campaign, arrived: true }) },
        },
      ],
    };
  },
});
