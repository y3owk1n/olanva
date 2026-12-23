import { z } from "zod";
import { defineSource, PAYMENT_KNOWN, text, type SourceEvent } from "@olanva/plugin-kit";
import { hmac, same } from "@olanva/plugin-kit";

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
const ZERO = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
const THREE = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);
export const major = (amount: number, currency: string) =>
  amount / (ZERO.has(currency) ? 1 : THREE.has(currency) ? 1000 : 100);

const at = (body: Record<string, any>) =>
  Number.isFinite(body["created"]) ? { timestamp: new Date(body["created"] * 1000).toISOString() } : {};
// The visitor's id as the site's tag or server gave it. A shop may use client_reference_id for its own.
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const visitorOf = (reference: unknown, metadata: unknown) => {
  const own = text((metadata as Record<string, unknown> | undefined)?.["olanva_id"]);
  const ref = text(reference);
  return own ?? (ref && ID.test(ref) ? ref : undefined);
};

export const stripe = defineSource({
  name: "stripe",
  title: "Stripe",
  kind: "webhook",
  settings,
  secrets: ["signingSecret"],
  guide: [
    "In Stripe, Developers, Webhooks, add an endpoint with this source's address and the events checkout.session.completed, checkout.session.async_payment_succeeded, invoice.paid, invoice_payment.paid and refund.created",
    "A Payment Link on your site carries the visit by itself. If your server makes the checkout, give it client_reference_id, and subscription_data.metadata.olanva_id for a subscription, with the visitor's id from olanva.fromRequest(req).anonymousId",
    "Copy the endpoint's signing secret, which starts with whsec_",
  ],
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
      if (r["status"] === "failed" || r["status"] === "canceled")
        return { ignored: `the refund ${String(r["status"])}` };
      return {
        events: [
          {
            type: "track",
            event: "Order Refunded",
            dedupKey: id,
            ...(Number.isFinite(body["created"]) && { timestamp: new Date(body["created"] * 1000).toISOString() }),
            properties: {
              refund_id: id,
              payment_id: text(r["payment_intent"]) ?? id,
              total: major(r["amount"], currency),
              currency,
            },
          },
        ],
      };
    }
    if (type === "invoice_payment.paid") {
      // An invoice names no payment since API version 2025-03-31, and a refund names nothing else, so which
      // payment was for which invoice is kept.
      const p = body["data"]?.["object"] as Record<string, any> | undefined;
      const [invoice, payment] = [text(p?.["invoice"]), text(p?.["payment"]?.["payment_intent"])];
      if (!invoice || !payment) return { ignored: "an invoice payment with no payment to refund" };
      return {
        events: [
          {
            type: "track",
            event: PAYMENT_KNOWN,
            dedupKey: `${invoice}:${payment}`,
            ...at(body),
            properties: { order_id: invoice, payment_id: payment },
            context: { quiet: true },
          },
        ],
      };
    }
    // A bank payment that takes days is the same sale, once it is through.
    const late = type === "checkout.session.async_payment_succeeded";
    const event = s.events[type] ?? (late ? s.events["checkout.session.completed"] : undefined);
    if (!event) return { ignored: `${type || "an event with no type"} is not mapped` };
    const o = body["data"]?.["object"];
    if (!o || typeof o !== "object" || !text(o["id"])) return { rejected: "no object in the event" };
    let key = text(o["id"])!;
    let amount: unknown;
    let email: string | undefined;
    let phone: string | undefined;
    let visitor: string | undefined;
    let renewal = false;
    if (type === "checkout.session.completed" || late) {
      if (o["mode"] === "setup") return { ignored: "a card saved, and nothing bought" };
      email = text(o["customer_details"]?.["email"]) ?? text(o["customer_email"]);
      phone = text(o["customer_details"]?.["phone"]);
      visitor = visitorOf(o["client_reference_id"], o["metadata"]);
      // A subscription's payments, its first included, arrive as invoice.paid. This one alone says whose visit it was.
      if (o["mode"] === "subscription") {
        const customer = text(o["customer"]);
        if (!visitor || !customer) return { ignored: "a subscription's payments come as invoice.paid" };
        return {
          events: [
            {
              type: "identify",
              dedupKey: `${key}:visitor`,
              ...at(body),
              anonymousId: visitor,
              traits: { ...(email && { email }), ...(phone && { phone }) },
              context: { externalIds: [{ type: "stripe_customer_id", id: customer }] },
            },
          ],
        };
      }
      if (o["payment_status"] === "unpaid") return { ignored: "not paid yet" };
      // With an invoice, keyed by it, so its own invoice.paid is the same event.
      key = text(o["invoice"]) ?? key;
      amount = o["amount_total"];
    } else if (type === "invoice.paid") {
      amount = o["amount_paid"];
      // The start of a free trial, or a month paid from credit.
      if (amount === 0) return { ignored: "an invoice of nothing" };
      renewal = o["billing_reason"] === "subscription_cycle";
      visitor =
        visitorOf(undefined, o["metadata"]) ??
        visitorOf(undefined, o["parent"]?.["subscription_details"]?.["metadata"]);
      email = text(o["customer_email"]);
      phone = text(o["customer_phone"]);
    } else if (type === "payment_intent.succeeded") {
      amount = o["amount_received"];
      email = text(o["receipt_email"]);
      visitor = visitorOf(undefined, o["metadata"]);
    }
    const currency = text(o["currency"])?.toUpperCase();
    const customer = text(o["customer"]);
    const e: SourceEvent = {
      type: "track",
      event,
      dedupKey: key,
      ...at(body),
      ...(visitor && { anonymousId: visitor }),
      properties: {
        order_id: key,
        ...(renewal && { renewal: true }),
        ...(text(o["payment_intent"]) && { payment_id: text(o["payment_intent"]) }),
        ...(typeof amount === "number" && currency && { total: major(amount, currency), currency }),
      },
      context: {
        ...((email || phone) && { traits: { ...(email && { email }), ...(phone && { phone }) } }),
        ...(customer && { externalIds: [{ type: "stripe_customer_id", id: customer }] }),
      },
    };
    return { events: [e] };
  },
});
