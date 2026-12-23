import { z } from "zod";
import { defineSource, lossless, text, type Mapped, type SourceEvent } from "@olanva/plugin-kit";
import { hmac, same } from "@olanva/plugin-kit";

// Shopify order webhooks (B181). Signed with HMAC-SHA256 of the raw body, base64, in
// X-Shopify-Hmac-Sha256. The order id is the dedupKey the storefront's own event uses (B22).
const settings = z.object({
  events: z
    .partialRecord(z.enum(["orders/create", "orders/paid"]), z.string().min(1).max(200))
    .default({ "orders/create": "Order Completed" })
    .meta({ title: "Events", description: "One per line, topic: event, such as orders/create: Order Completed" }),
});

type Line = {
  product_id?: unknown;
  variant_id?: unknown;
  sku?: unknown;
  title?: unknown;
  quantity?: unknown;
  price?: unknown;
};
const num = (v: unknown) =>
  (typeof v === "string" || typeof v === "number") && Number.isFinite(Number(v)) ? Number(v) : undefined;

// B269: what was paid back on an order, from the refund's own transactions. Shopify's Refund has the
// order's id and no customer. A restock with no money back is no refund.
function refund(body: string): Mapped {
  let r: Record<string, any>;
  try {
    r = lossless(body) as Record<string, any>;
  } catch {
    return { rejected: "body is not JSON" };
  }
  const id = text(r["id"]);
  const order = text(r["order_id"]);
  if (!id || !order) return { rejected: "no refund or order id" };
  const back = (Array.isArray(r["transactions"]) ? (r["transactions"] as Record<string, unknown>[]) : []).filter(
    (t) => t["kind"] === "refund" && t["status"] !== "failure" && t["status"] !== "error",
  );
  const total = back.reduce((n, t) => n + (num(t["amount"]) ?? 0), 0);
  if (!total) return { ignored: "nothing was paid back" };
  const at = Date.parse(String(r["created_at"] ?? ""));
  return {
    events: [
      {
        type: "track",
        event: "Order Refunded",
        dedupKey: `refund:${id}`,
        ...(!Number.isNaN(at) && { timestamp: new Date(at).toISOString() }),
        properties: { order_id: order, refund_id: id, total, currency: text(back[0]!["currency"]) },
      },
    ],
  };
}

const when = (v: unknown) =>
  text(v) && !Number.isNaN(Date.parse(String(v))) ? { timestamp: new Date(String(v)).toISOString() } : {};
// The page they first came to, with the campaign in it. Shopify gives its path alone.
function landed(site: unknown, shop: string | undefined): string | undefined {
  const at = text(site);
  if (!at) return undefined;
  if (/^https?:\/\//.test(at)) return URL.canParse(at) ? at : undefined;
  return shop && URL.canParse(at, `https://${shop}`) ? new URL(at, `https://${shop}`).href : undefined;
}
function placed(a: unknown): Record<string, string> | undefined {
  const b = (a ?? {}) as Record<string, unknown>;
  const out = Object.fromEntries(
    Object.entries({
      city: text(b["city"]),
      state: text(b["province_code"]),
      postalCode: text(b["zip"]),
      country: text(b["country_code"]),
    }).filter(([, v]) => v),
  ) as Record<string, string>;
  return Object.keys(out).length ? out : undefined;
}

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
    "Subscribe to refunds/create and orders/cancelled the same way, so refunds and cancelled orders come off your sales",
    "With the Olanva tag on your store, each order carries the visit that made it",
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
    if (topic === "refunds/create") return refund(h.body);
    const cancelled = topic === "orders/cancelled";
    const event = cancelled ? "Order Refunded" : s.events[topic as keyof typeof s.events];
    if (!event) return { ignored: `topic ${topic || "missing"} is not mapped` };
    let order: Record<string, any>;
    try {
      order = lossless(h.body) as Record<string, any>;
    } catch {
      return { rejected: "body is not JSON" };
    }
    const id = text(order["id"]);
    if (!id) return { rejected: "no order id" };
    if (order["test"] === true) return { ignored: "a test order" };
    if (cancelled) {
      // Money that was taken comes back as a refund, with its own amount. With none taken, as with cash on
      // delivery, the whole order is off (B269).
      if (!["pending", "authorized", "voided", "expired"].includes(String(order["financial_status"])))
        return { ignored: "its refund says what was paid back" };
      return {
        events: [
          {
            type: "track",
            event,
            dedupKey: `cancel:${id}`,
            ...when(order["cancelled_at"]),
            properties: { order_id: id },
          },
        ],
      };
    }
    const customer = order["customer"] ?? {};
    const email = text(order["email"]) ?? text(customer["email"]);
    const phone = text(order["phone"]) ?? text(customer["phone"]);
    const lines: Line[] = Array.isArray(order["line_items"]) ? order["line_items"] : [];
    const products = lines.map((l) => {
      const p = {
        product_id: text(l.product_id),
        variant_id: text(l.variant_id),
        sku: text(l.sku),
        name: text(l.title),
        quantity: num(l.quantity),
        price: num(l.price),
      };
      return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
    });
    const customerId = text(customer["id"]);
    // Put on the cart by the site's tag, so the order is of the visit that made it.
    const noted = (
      Array.isArray(order["note_attributes"]) ? (order["note_attributes"] as { name?: unknown; value?: unknown }[]) : []
    ).find((n) => n.name === "__olanva");
    const visitor = text(noted?.value);
    const till = order["source_name"] === "pos";
    const [ip, userAgent] = [
      text(order["browser_ip"]) ?? text(order["client_details"]?.["browser_ip"]),
      text(order["client_details"]?.["user_agent"]),
    ];
    const landing = till ? undefined : landed(order["landing_site"], h.header("x-shopify-shop-domain"));
    const from = text(order["referring_site"]);
    const names = {
      firstName: text(customer["first_name"]) ?? text(order["billing_address"]?.["first_name"]),
      lastName: text(customer["last_name"]) ?? text(order["billing_address"]?.["last_name"]),
    };
    const address = placed(order["billing_address"] ?? order["shipping_address"]);
    const traits = Object.fromEntries(Object.entries({ email, phone, ...names, address }).filter(([, v]) => v));
    const e: SourceEvent = {
      type: "track",
      event,
      dedupKey: id,
      shared: true,
      ...when(order["created_at"]),
      ...(visitor && { anonymousId: visitor }),
      properties: { order_id: id, total: num(order["total_price"]), currency: text(order["currency"]), products },
      context: {
        ...(Object.keys(traits).length && { traits }),
        ...(till
          ? { offline: "store" }
          : {
              ...(ip && { ip }),
              ...(userAgent && { userAgent }),
              ...(landing && { page: { url: landing, ...(from && { referrer: from }) } }),
            }),
        // With no visit of theirs to go by, how Shopify says they came is the visit.
        ...(!visitor && landing && { arrived: true }),
        ...(customerId && { externalIds: [{ type: "shopify_customer_id", id: customerId }] }),
      },
    };
    return { events: [e] };
  },
});
