import { z } from "zod";
import { defineSource, lossless, text, type SourceEvent } from "@fluxwren/plugin-kit";
import { hmac, same } from "@fluxwren/plugin-kit";

// Shopify order webhooks (B181). Signed with HMAC-SHA256 of the raw body, base64, in
// X-Shopify-Hmac-Sha256. The order id is the dedupKey the storefront's own event uses (B22).
const settings = z.object({
  events: z
    .partialRecord(z.enum(["orders/create", "orders/paid"]), z.string().min(1).max(200))
    .default({ "orders/create": "Order Completed" })
    .meta({ title: "Events", description: "One per line, topic: event, such as orders/create: Order Completed" }),
});

type Line = { product_id?: unknown; variant_id?: unknown; sku?: unknown; title?: unknown; quantity?: unknown; price?: unknown };
const num = (v: unknown) => (typeof v === "string" || typeof v === "number") && Number.isFinite(Number(v)) ? Number(v) : undefined;

export const shopify = defineSource({
  name: "shopify",
  title: "Shopify",
  kind: "webhook",
  settings,
  secrets: ["webhookSecret"],
  guide: [
    "For webhooks you add in Shopify admin under Settings, Notifications, Webhooks: the key shown there that your webhooks are signed with",
    "For an app's webhooks: the app's client secret",
    "Subscribe to orders/create, in JSON, sending to this source's address",
  ],
  verify(h, _s, secrets) {
    const secret = secrets["webhookSecret"];
    if (!secret) return "no signing secret saved";
    const sent = h.header("x-shopify-hmac-sha256");
    if (!sent) return "unsigned";
    return same(sent, hmac(secret, h.raw, "base64")) ? undefined : "bad signature";
  },
  hook(h, s) {
    const topic = h.header("x-shopify-topic") ?? "";
    const event = s.events[topic as keyof typeof s.events];
    if (!event) return { ignored: `topic ${topic || "missing"} is not mapped` };
    let order: Record<string, any>;
    try {
      order = lossless(h.body) as Record<string, any>;
    } catch {
      return { rejected: "body is not JSON" };
    }
    const id = text(order["id"]);
    if (!id) return { rejected: "no order id" };
    const customer = order["customer"] ?? {};
    const email = text(order["email"]) ?? text(customer["email"]);
    const phone = text(order["phone"]) ?? text(customer["phone"]);
    const lines: Line[] = Array.isArray(order["line_items"]) ? order["line_items"] : [];
    const products = lines.map((l) => {
      const p = { product_id: text(l.product_id), variant_id: text(l.variant_id), sku: text(l.sku), name: text(l.title), quantity: num(l.quantity), price: num(l.price) };
      return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
    });
    const customerId = text(customer["id"]);
    const e: SourceEvent = {
      type: "track",
      event,
      dedupKey: id,
      shared: true,
      ...(text(order["created_at"]) && !Number.isNaN(Date.parse(order["created_at"])) && { timestamp: new Date(order["created_at"]).toISOString() }),
      properties: { order_id: id, total: num(order["total_price"]), currency: text(order["currency"]), products },
      context: {
        ...((email || phone) && { traits: { ...(email && { email }), ...(phone && { phone }) } }),
        ...(customerId && { externalIds: [{ type: "shopify_customer_id", id: customerId }] }),
      },
    };
    return { events: [e] };
  },
});
