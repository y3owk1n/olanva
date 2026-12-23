import { z } from "zod";
import { at, defineSource, type SourceEvent } from "@olanva/plugin-kit";
import { hmac, same } from "@olanva/plugin-kit";

// Any vendor that signs its webhook body with HMAC-SHA256: the header, an optional prefix such as
// "sha256=", and hex or base64. Fields are read by dotted path.
const settings = z.object({
  header: z.string().trim().min(1).max(100).meta({
    title: "Signature header",
    description: "The request header that carries the signature, such as typeform-signature",
  }),
  prefix: z
    .string()
    .max(20)
    .default("")
    .meta({ title: "Signature prefix", description: "Text before the signature, such as sha256=" }),
  encoding: z.enum(["hex", "base64"]).default("hex").meta({ title: "Signature encoding" }),
  event: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .meta({ title: "Event name", description: "What each webhook becomes, such as Form Submitted" }),
  id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .meta({ title: "Id field", description: "The field holding the record's id, such as event_id" }),
  // The id is also the one the site's own event uses as its dedupKey, so they are one event.
  shared: z.boolean().default(false).meta({ title: "The site's own event uses this id too" }),
  timestamp: z.string().max(200).optional().meta({ title: "Time field" }),
  email: z.string().max(200).optional().meta({ title: "Email field" }),
  phone: z.string().max(200).optional().meta({ title: "Phone field" }),
  userId: z.string().max(200).optional().meta({ title: "User id field" }),
  // The object whose fields become properties. None when absent, since a body may hold personal data.
  properties: z
    .string()
    .max(200)
    .optional()
    .meta({ title: "Properties from", description: "The object whose fields become the event's properties" }),
  // Purposes a field of the body grants (true) or denies (false), dated by the event (B59).
  consent: z
    .record(z.string(), z.string().max(200))
    .default({})
    .meta({ title: "Consent fields", description: "One per line, purpose: field, such as marketing: answers.ads_ok" }),
});

export const signedWebhook = defineSource({
  name: "signed-webhook",
  title: "Signed webhook",
  kind: "webhook",
  settings,
  secrets: ["signingSecret"],
  guide: [
    "In the app's webhook settings, copy its signing secret, or set one",
    "Note the request header it puts the signature in",
  ],
  verify(h, s, secrets) {
    const secret = secrets["signingSecret"];
    if (!secret) return "no signing secret saved";
    const sent = h.header(s.header);
    if (!sent) return "unsigned";
    if (!sent.startsWith(s.prefix)) return "bad signature";
    const given = sent.slice(s.prefix.length);
    return same(s.encoding === "hex" ? given.toLowerCase() : given, hmac(secret, h.raw, s.encoding))
      ? undefined
      : "bad signature";
  },
  hook(h, s) {
    let body: unknown;
    try {
      body = JSON.parse(h.body);
    } catch {
      return { rejected: "body is not JSON" };
    }
    const id = at(body, s.id);
    if (typeof id !== "string" && typeof id !== "number") return { rejected: "no id at the id path" };
    const text = (path?: string) => {
      const v = path ? at(body, path) : undefined;
      return typeof v === "string" && v ? v : undefined;
    };
    const props = s.properties ? at(body, s.properties) : {};
    const time = text(s.timestamp);
    const when = time && !Number.isNaN(Date.parse(time)) ? new Date(time).toISOString() : undefined;
    const consent = Object.entries(s.consent).flatMap(([purpose, path]) => {
      const v = at(body, path);
      return typeof v === "boolean" ? [{ purpose, granted: v, at: when ?? "" }] : [];
    });
    const [email, phone, userId] = [text(s.email), text(s.phone), text(s.userId)];
    const event: SourceEvent = {
      type: "track",
      event: s.event,
      dedupKey: String(id),
      shared: s.shared,
      ...(when && { timestamp: when }),
      ...(consent.length && { consent }),
      ...(userId && { userId }),
      properties: props && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, unknown>) : {},
      ...((email || phone) && { context: { traits: { ...(email && { email }), ...(phone && { phone }) } } }),
    };
    return { events: [event] };
  },
});
