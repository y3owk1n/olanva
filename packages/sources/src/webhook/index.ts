import { z } from "zod";
import { at, defineSource, type SourceEvent } from "../module.js";
import { hmac, same } from "../sign.js";

// Any vendor that signs its webhook body with HMAC-SHA256: the header, an optional prefix such as
// "sha256=", and hex or base64. Fields are read by dotted path.
const settings = z.object({
  header: z.string().trim().min(1).max(100),
  prefix: z.string().max(20).default(""),
  encoding: z.enum(["hex", "base64"]).default("hex"),
  event: z.string().trim().min(1).max(200),
  id: z.string().trim().min(1).max(200),
  timestamp: z.string().max(200).optional(),
  email: z.string().max(200).optional(),
  phone: z.string().max(200).optional(),
  userId: z.string().max(200).optional(),
  // The object whose fields become properties. The whole body when absent.
  properties: z.string().max(200).optional(),
});

export const signedWebhook = defineSource({
  name: "signed-webhook",
  title: "Signed webhook",
  kind: "webhook",
  settings,
  secrets: ["signingSecret"],
  guide: ["signingSecret: the secret the vendor shows for the webhook, or the one you gave it", "header: the request header that carries the signature"],
  verify(h, s, secrets) {
    const secret = secrets["signingSecret"];
    if (!secret) return "no signing secret saved";
    const sent = h.header(s.header);
    if (!sent) return "unsigned";
    if (!sent.startsWith(s.prefix)) return "bad signature";
    return same(sent.slice(s.prefix.length), hmac(secret, h.body, s.encoding)) ? undefined : "bad signature";
  },
  hook(h, s) {
    let body: unknown;
    try {
      body = JSON.parse(h.body);
    } catch {
      return { rejected: "body is not JSON" };
    }
    const id = at(body, s.id);
    if (typeof id !== "string" && typeof id !== "number") return { rejected: `no id at ${s.id}` };
    const text = (path?: string) => {
      const v = path ? at(body, path) : undefined;
      return typeof v === "string" && v ? v : undefined;
    };
    const props = s.properties ? at(body, s.properties) : body;
    const time = text(s.timestamp);
    const [email, phone, userId] = [text(s.email), text(s.phone), text(s.userId)];
    const event: SourceEvent = {
      type: "track",
      event: s.event,
      dedupKey: String(id),
      ...(time && !Number.isNaN(Date.parse(time)) && { timestamp: new Date(time).toISOString() }),
      ...(userId && { userId }),
      properties: props && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, unknown>) : {},
      ...((email || phone) && { context: { traits: { ...(email && { email }), ...(phone && { phone }) } } }),
    };
    return { events: [event] };
  },
});
