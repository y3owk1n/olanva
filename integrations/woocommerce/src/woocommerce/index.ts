import { z } from "zod";
import { defineSource, text, type SourceEvent } from "@olanva/plugin-kit";
import { hmac, same } from "@olanva/plugin-kit";

// WooCommerce order webhooks (B220), from class-wc-webhook.php on trunk, read 2026-12-21. Signed
// with HMAC-SHA256 of the raw body, base64, in X-WC-Webhook-Signature. The order fields follow the
// REST API's v3 order. Not verified against a live store.
const settings = z.object({
  paid: z
    .string()
    .min(1)
    .max(200)
    .default("Order Completed")
    .meta({ title: "Paid order event", description: "The event a paid order becomes." }),
  refunded: z
    .string()
    .min(1)
    .max(200)
    .default("Order Refunded")
    .meta({ title: "Refunded order event", description: "The event a refunded order becomes." }),
});

const PAID = new Set(["processing", "completed"]);
// Sent unsigned when a webhook is saved. No signature, and the body is only this.
const PING = /^webhook_id=\d+$/;

type Line = {
  product_id?: unknown;
  variation_id?: unknown;
  sku?: unknown;
  name?: unknown;
  quantity?: unknown;
  price?: unknown;
};
const num = (v: unknown) =>
  ((typeof v === "string" && v.trim() !== "") || typeof v === "number") && Number.isFinite(Number(v))
    ? Number(v)
    : undefined;
const gmt = (v: unknown) => {
  const s = text(v);
  const t = s ? Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}Z`) : NaN;
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
};

function placed(b: Record<string, unknown>): Record<string, string> | undefined {
  const out = Object.fromEntries(
    Object.entries({
      city: text(b["city"]),
      state: text(b["state"]),
      postalCode: text(b["postcode"]),
      country: text(b["country"]),
    }).filter(([, v]) => v),
  ) as Record<string, string>;
  return Object.keys(out).length ? out : undefined;
}

export const woocommerce = defineSource({
  name: "woocommerce",
  title: "WooCommerce",
  kind: "webhook",
  ownIds: ["woocommerce_customer_id"],
  settings,
  secrets: ["webhookSecret"],
  guide: [
    "In WordPress, open WooCommerce, Settings, Advanced, Webhooks, and add a webhook",
    "Topic Order updated, API version 3, delivering to this source's address. Add a second for Order created",
    "Type a secret of your own in Secret, and paste the same here",
  ],
  verify(h, _s, secrets) {
    if (!h.header("x-wc-webhook-topic") && PING.test(h.body.trim())) return undefined;
    const secret = secrets["webhookSecret"];
    if (!secret) return "no signing secret saved";
    const sent = h.header("x-wc-webhook-signature");
    if (!sent) return "unsigned";
    return same(sent, hmac(secret, h.raw, "base64")) ? undefined : "bad signature";
  },
  hook(h, s) {
    const topic = h.header("x-wc-webhook-topic");
    if (!topic) return { ignored: "the ping WooCommerce sends when a webhook is saved" };
    if (topic !== "order.created" && topic !== "order.updated") return { ignored: `topic ${topic} is not read` };
    let order: Record<string, any>;
    try {
      order = JSON.parse(h.body) as Record<string, any>;
    } catch {
      return { rejected: "body is not JSON" };
    }
    const id = text(order["id"]);
    if (!id) return { rejected: "no order id" };
    const status = text(order["status"]) ?? "";
    const refunded = status === "refunded";
    // Cash on delivery counts from the start, so it comes off when it is cancelled. One never counted has nothing to take off.
    if (
      status === "cancelled" &&
      (order["payment_method"] === "cod" || text(order["date_paid_gmt"])) &&
      !(order["refunds"] as unknown[] | undefined)?.length
    ) {
      const at = gmt(order["date_modified_gmt"]);
      return {
        events: [
          {
            type: "track",
            event: s.refunded,
            dedupKey: `cancel:${id}`,
            ...(at && { timestamp: at }),
            properties: { order_id: id },
          },
        ],
      };
    }
    if (!PAID.has(status) && !refunded) return { ignored: `order is ${status || "without a status"}, not paid` };

    const billing = order["billing"] ?? {};
    const email = text(billing["email"]);
    const phone = text(billing["phone"]);
    const lines: Line[] = Array.isArray(order["line_items"]) ? order["line_items"] : [];
    const products = lines.map((l) => {
      const p = {
        product_id: text(l.product_id),
        variant_id: num(l.variation_id) ? text(l.variation_id) : undefined,
        sku: text(l.sku),
        name: text(l.name),
        quantity: num(l.quantity),
        price: num(l.price),
      };
      return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined));
    });
    const customer = num(order["customer_id"]) ? text(order["customer_id"]) : undefined;
    const traits = Object.fromEntries(
      Object.entries({
        email,
        phone,
        firstName: text(billing["first_name"]),
        lastName: text(billing["last_name"]),
        address: placed(billing),
      }).filter(([, v]) => v),
    );
    const when = refunded
      ? (gmt(order["date_modified_gmt"]) ?? gmt(order["date_paid_gmt"]))
      : (gmt(order["date_paid_gmt"]) ?? gmt(order["date_created_gmt"]));
    // WooCommerce keeps how the buyer came with the order. It stands in for a visit when the tag saw none.
    const meta = new Map(
      (Array.isArray(order["meta_data"]) ? (order["meta_data"] as { key?: unknown; value?: unknown }[]) : []).map(
        (m) => [text(m.key) ?? "", text(m.value)],
      ),
    );
    const visitor = meta.get("_olanva_id") ?? meta.get("olanva_id");
    const came = (k: string) => {
      const v = meta.get(`_wc_order_attribution_${k}`);
      return v && v !== "(none)" && v !== "(direct)" ? v : undefined;
    };
    const campaign = Object.fromEntries(
      Object.entries({
        source: came("utm_source"),
        medium: came("utm_medium"),
        name: came("utm_campaign"),
        term: came("utm_term"),
        content: came("utm_content"),
      }).filter(([, v]) => v),
    );
    const [entry, referrer] = [came("session_entry"), came("referrer")];
    const [ip, userAgent] = [text(order["customer_ip_address"]), text(order["customer_user_agent"])];
    const page = entry && URL.canParse(entry) ? { url: entry, ...(referrer && { referrer }) } : undefined;
    const renewal = order["created_via"] === "subscription";
    const context = {
      ...(ip && { ip }),
      ...(userAgent && { userAgent }),
      ...(page && { page }),
      ...(Object.keys(campaign).length && { campaign }),
      ...(!visitor && !renewal && (page || Object.keys(campaign).length) && { arrived: true }),
      ...(Object.keys(traits).length && { traits }),
      ...(customer && { externalIds: [{ type: "woocommerce_customer_id", id: customer }] }),
    };
    // B269: each refund the order lists, with its own id. Its total is written as a minus.
    const back = (Array.isArray(order["refunds"]) ? (order["refunds"] as Record<string, unknown>[]) : []).flatMap(
      (x) => {
        const total = Math.abs(num(x["total"]) ?? 0);
        const at = gmt(order["date_modified_gmt"]);
        return text(x["id"]) && total
          ? [
              {
                type: "track" as const,
                event: s.refunded,
                dedupKey: `${id}:refund:${text(x["id"])}`,
                ...(at && { timestamp: at }),
                properties: { order_id: id, refund_id: text(x["id"]), total, currency: text(order["currency"]) },
                context,
              },
            ]
          : [];
      },
    );
    if (refunded && back.length) return { events: back };
    const e: SourceEvent = {
      type: "track",
      event: refunded ? s.refunded : s.paid,
      // Paid: the order id the storefront's own event uses (B22). A refund is its own event.
      dedupKey: refunded ? `${id}:refunded` : id,
      shared: !refunded,
      ...(when && { timestamp: when }),
      ...(visitor && { anonymousId: visitor }),
      properties: {
        order_id: id,
        ...(renewal && !refunded && { renewal: true }),
        total: num(order["total"]),
        currency: text(order["currency"]),
        products,
      },
      context,
    };
    return { events: [e, ...back] };
  },
});
