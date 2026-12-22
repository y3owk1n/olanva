import { z } from "zod";
import { defineSource, text, type SourceEvent } from "@fluxwren/plugin-kit";
import { hmac, same } from "@fluxwren/plugin-kit";

// Stripe webhooks (B182). Stripe-Signature is t=<seconds>,v1=<hex HMAC-SHA256 of "t.body">, with
// one v1 per active secret. Stripe's libraries refuse a signature older than 5 minutes.
const TOLERANCE_S = 300;

const settings = z.object({
  events: z
    .record(z.string().regex(/^[a-z_.]+$/), z.string().min(1).max(200))
    .default({ "checkout.session.completed": "Order Completed", "invoice.paid": "Order Completed" })
    .meta({ title: "Events", description: "One per line, Stripe event: event, such as invoice.paid: Order Completed" }),
});

// Amounts come in the currency's smallest unit. ISK and UGX are sent with two decimals anyway.
const ZERO = new Set(["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "VND", "VUV", "XAF", "XOF", "XPF"]);
const THREE = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
export const major = (amount: number, currency: string) => amount / (ZERO.has(currency) ? 1 : THREE.has(currency) ? 1000 : 100);

export const stripe = defineSource({
  name: "stripe",
  title: "Stripe",
  kind: "webhook",
  settings,
  secrets: ["signingSecret"],
  guide: ["In Stripe, Developers, Webhooks, add an endpoint with this source's address and the events checkout.session.completed, invoice.paid and refund.created", "Copy the endpoint's signing secret, which starts with whsec_"],
  verify(h, _s, secrets, now) {
    const secret = secrets["signingSecret"];
    if (!secret) return "no signing secret saved";
    const sent = h.header("stripe-signature");
    if (!sent) return "unsigned";
    const parts = sent.split(",").map((p) => p.trim().split(/=(.*)/s) as [string, string?]);
    const t = parts.find(([k]) => k === "t")?.[1];
    if (!t || !/^\d+$/.test(t)) return "bad signature";
    const expected = hmac(secret, Buffer.concat([Buffer.from(`${t}.`), h.raw]), "hex");
    if (!parts.some(([k, v]) => k === "v1" && v !== undefined && same(v, expected))) return "bad signature";
    return Math.abs(now.getTime() / 1000 - Number(t)) > TOLERANCE_S ? "signature too old" : undefined;
  },
  hook(h, s) {
    let body: Record<string, any>;
    try {
      body = JSON.parse(h.body);
    } catch {
      return { rejected: "body is not JSON" };
    }
    const type = text(body["type"]) ?? "";
    if (type === "refund.created") {
      // B269: Stripe's Refund names its payment and no customer. Its amount is this refund's alone.
      const r = body["data"]?.["object"] as Record<string, unknown> | undefined;
      const [id, currency] = [text(r?.["id"]), text(r?.["currency"])?.toUpperCase()];
      if (!r || !id || !currency || typeof r["amount"] !== "number") return { rejected: "no refund in the event" };
      if (r["status"] === "failed" || r["status"] === "canceled") return { ignored: `the refund ${String(r["status"])}` };
      return { events: [{ type: "track", event: "Order Refunded", dedupKey: id, ...(Number.isFinite(body["created"]) && { timestamp: new Date(body["created"] * 1000).toISOString() }), properties: { refund_id: id, payment_id: text(r["payment_intent"]) ?? id, total: major(r["amount"], currency), currency } }] };
    }
    const event = s.events[type];
    if (!event) return { ignored: `${type || "an event with no type"} is not mapped` };
    const o = body["data"]?.["object"];
    if (!o || typeof o !== "object" || !text(o["id"])) return { rejected: "no object in the event" };
    let key = text(o["id"])!;
    let amount: unknown;
    let email: string | undefined;
    let phone: string | undefined;
    if (type === "checkout.session.completed") {
      // A subscription's payments, its first included, arrive as invoice.paid.
      if (o["mode"] === "subscription") return { ignored: "a subscription's payments come as invoice.paid" };
      if (o["payment_status"] === "unpaid") return { ignored: "not paid yet" };
      // With an invoice, keyed by it, so its own invoice.paid is the same event.
      key = text(o["invoice"]) ?? key;
      amount = o["amount_total"];
      email = text(o["customer_details"]?.["email"]) ?? text(o["customer_email"]);
      phone = text(o["customer_details"]?.["phone"]);
    } else if (type === "invoice.paid") {
      amount = o["amount_paid"];
      email = text(o["customer_email"]);
      phone = text(o["customer_phone"]);
    }
    const currency = text(o["currency"])?.toUpperCase();
    const customer = text(o["customer"]);
    const e: SourceEvent = {
      type: "track",
      event,
      dedupKey: key,
      ...(Number.isFinite(body["created"]) && { timestamp: new Date(body["created"] * 1000).toISOString() }),
      properties: { order_id: key, ...(text(o["payment_intent"]) && { payment_id: text(o["payment_intent"]) }), ...(typeof amount === "number" && currency && { total: major(amount, currency), currency }) },
      context: {
        ...((email || phone) && { traits: { ...(email && { email }), ...(phone && { phone }) } }),
        ...(customer && { externalIds: [{ type: "stripe_customer_id", id: customer }] }),
      },
    };
    return { events: [e] };
  },
});
