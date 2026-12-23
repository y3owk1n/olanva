import { z } from "zod";
import { commerce, contact } from "@olanva/plugin-kit/standard";
import {
  defineDestination,
  resultFromResponse,
  type Issue,
  type Result,
  type RoutedEvent,
  type SendContext,
} from "@olanva/plugin-kit";

// Field names from Microsoft Advertising's Conversions API guide on learn.microsoft.com, read
// 2026-12-21 (updated 2026-12-04). Not verified against a live UET tag.

export type MicrosoftSettings = { tagId: string; apiToken: string };

export type MicrosoftEvent = {
  eventType: "pageLoad" | "custom";
  eventId: string;
  eventName?: string;
  eventTime: number;
  eventSourceUrl?: string;
  referrerUrl?: string;
  pageTitle?: string;
  userData: {
    em?: string;
    ph?: string;
    externalId?: string;
    msclkid?: string;
    clientIpAddress?: string;
    clientUserAgent?: string;
  };
  customData?: Record<string, unknown>;
};

const settings: z.ZodType<MicrosoftSettings> = z.object({
  tagId: z
    .string()
    .regex(/^\d{4,12}$/, "the UET tag id, digits only")
    .meta({ title: "UET tag id", description: "In Microsoft Advertising under Tools, then UET tag. Digits only." }),
  apiToken: z.string().min(20).meta({
    title: "Conversions API token",
    description: "On the UET tag, choose Use Conversions API, then Copy token.",
  }),
});

// The standard vocabulary as the event actions Microsoft's retail goals use. Not verified.
export const MICROSOFT_EVENTS: Record<string, string> = {
  "Products Searched": "search",
  "Product Viewed": "view_item",
  "Product Added": "add_to_cart",
  "Checkout Started": "begin_checkout",
  "Order Completed": "purchase",
  "Signed Up": "sign_up",
  "Lead Created": "submit_lead_form",
};

export function mapMicrosoft(e: RoutedEvent, _s: MicrosoftSettings): MicrosoftEvent | null {
  if (e.type !== "track" && e.type !== "page") return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const page = (ctx["page"] ?? {}) as Record<string, unknown>;
  const who = contact(ev);
  const c = commerce(props);
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const url = (props["url"] ?? page["url"]) as string | undefined;
  const referrer = (props["referrer"] ?? page["referrer"]) as string | undefined;
  const title = (props["title"] ?? page["title"]) as string | undefined;
  const click = ctx["clickIds"]?.["msclkid"];
  const products = c.products.filter((p) => p.id);
  const customData = {
    ...(c.value !== undefined && { value: c.value }),
    ...(c.currency && { currency: c.currency }),
    ...(c.orderId && { transactionId: c.orderId }),
    ...(c.query && { searchTerm: c.query }),
    ...(products.length && {
      items: products.map((p) => ({
        id: p.id,
        ...(p.quantity !== undefined && { quantity: p.quantity }),
        ...(p.price !== undefined && { price: p.price }),
        ...(p.name && { name: p.name }),
      })),
    }),
  };
  return {
    eventType: e.type === "page" ? "pageLoad" : "custom",
    eventId: e.messageId,
    ...(e.type === "track" && { eventName: MICROSOFT_EVENTS[String(e.event)] ?? String(e.event) }),
    eventTime: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
    ...(url && { eventSourceUrl: url }),
    ...(referrer && { referrerUrl: referrer }),
    ...(title && { pageTitle: title }),
    userData: {
      ...(who.email && { em: who.email }),
      ...(who.phone && { ph: who.phone }),
      // A user id only. An anonymous id may be ephemeral and is never an external id (D14).
      ...(typeof ev["userId"] === "string" && { externalId: ev["userId"] }),
      ...(typeof click === "string" && { msclkid: click.replace(/-/g, "") }),
      ...(ctx["ip"] && { clientIpAddress: ctx["ip"] }),
      ...(ctx["userAgent"] && { clientUserAgent: ctx["userAgent"] }),
    },
    ...(Object.keys(customData).length && { customData }),
  };
}

// Microsoft names refused events by index in error.details, on a 400 or alongside a 200.
function refused(body: unknown): Map<number, string> {
  const details =
    (body as { body?: { error?: { details?: unknown } } } | undefined)?.body?.error?.details ??
    (body as { error?: { details?: unknown } } | undefined)?.error?.details;
  const out = new Map<number, string>();
  if (!Array.isArray(details)) return out;
  for (const d of details as { index?: number; isWarning?: boolean; errorMessage?: string; propertyName?: string }[]) {
    if (typeof d.index === "number" && !d.isWarning)
      out.set(d.index, `${d.propertyName ?? "event"}: ${d.errorMessage ?? "refused"}`);
  }
  return out;
}

// Not verified against a live Microsoft Advertising account. Built from the guide read 2026-12-21.
export const microsoftAds = defineDestination<MicrosoftSettings>({
  name: "microsoft-ads",
  title: "Microsoft Ads",
  category: "ads",
  purchase: { event: "purchase", names: MICROSOFT_EVENTS },
  settings,
  secrets: ["apiToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  // Microsoft matches on these only. IP and user agent help but never identify alone.
  skip(e) {
    const ev = e as Record<string, any>;
    const who = contact(ev);
    return who.email || who.phone || typeof ev["userId"] === "string" || ev["context"]?.["clickIds"]?.["msclkid"]
      ? undefined
      : "Microsoft needs an email, phone, user id or Microsoft click to match the person";
  },
  map: mapMicrosoft,
  hashed: [
    { path: "userData.em", kind: "email_bare" },
    { path: "userData.ph", kind: "phone" },
    { path: "userData.externalId", kind: "id" },
  ],
  match: { clickIds: ["msclkid"], cookies: [], profile: { clickWindowMs: 90 * 86_400_000, ids: ["email", "phone"] } },
  guide: [
    "In Microsoft Advertising, open Tools, then UET tag, and edit your tag. Its id is in the list.",
    "Choose Save and next, then Use Conversions API under Set up tagging, and Copy token.",
    "Paste both here. Microsoft has no test mode, so check the tag's status in Microsoft Advertising after a test send.",
  ],
  validate(payload) {
    const p = payload as MicrosoftEvent;
    const issues: Issue[] = [];
    if (p.eventType === "pageLoad" && !p.eventSourceUrl)
      issues.push({ field: "eventSourceUrl", message: "a page view needs the page address" });
    const { em, ph, externalId, msclkid } = p.userData;
    if (!em && !ph && !externalId && !msclkid)
      issues.push({ field: "userData", message: "an email, phone, user id or Microsoft click to match the person" });
    if (p.userData.msclkid && !/^[0-9a-f]{32}$/i.test(p.userData.msclkid))
      issues.push({ field: "userData.msclkid", message: "a Microsoft click id, 32 hex digits" });
    return issues;
  },
  maxEventAgeMs: 90 * 86_400_000,
  sentLabel: "accepted by Microsoft",
  errors: [
    {
      match: /Unauthorized|not authorized/i,
      field: "apiToken",
      fix: "Copy the token again from the UET tag's Conversions API setting, and check the tag id is the same tag.",
    },
    {
      match: /msclkid/i,
      fix: "The click id did not look like a Microsoft click. It is sent as captured, without hyphens.",
    },
  ],
  server: {
    // Microsoft takes 1,000 events a request.
    batchSize: 500,
    // With continueOnValidationError, Microsoft keeps the valid events and names the refused ones.
    send: (payloads, s, ctx) => post(payloads, s, ctx),
  },
});

async function post(payloads: unknown[], s: MicrosoftSettings, ctx: SendContext): Promise<Result[]> {
  let r: Result;
  try {
    const res = await ctx.fetch(`https://capi.uet.microsoft.com/v1/${s.tagId}/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${s.apiToken}`, "content-type": "application/json" },
      body: JSON.stringify({ data: payloads, continueOnValidationError: true, dataProvider: "olanva" }),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    r = await resultFromResponse(res, ctx.now);
  } catch (err) {
    r = { ok: false, retryable: true, error: { message: `could not reach Microsoft: ${String(err)}` } };
  }
  const named = refused(r.ok ? r.response : r.error);
  const rest = payloads.flatMap((_, i) => (named.has(i) ? [] : [i]));
  let results: Result[] = rest.map(() => r);
  // It names ten at most, and says how many it took. When that is fewer than it didn't name, the rest go again
  // in halves, which their ids make safe, until each it left out is named.
  const took = r.ok
    ? (r.response as { body?: { eventsReceived?: unknown } } | undefined)?.body?.eventsReceived
    : undefined;
  if (typeof took === "number" && took < rest.length && payloads.length > 1) {
    const again = rest.map((i) => payloads[i]);
    const half = Math.ceil(again.length / 2);
    results = [
      ...(await post(again.slice(0, half), s, ctx)),
      ...(again.length > 1 ? await post(again.slice(half), s, ctx) : []),
    ];
  }
  const out: Result[] = new Array(payloads.length);
  for (const [i, why] of named)
    if (i < out.length)
      out[i] = {
        ok: false,
        retryable: false,
        error: { message: why, ...(!r.ok && { status: r.error.status, body: r.error.body }) },
      };
  for (const [n, i] of rest.entries()) out[i] = results[n]!;
  return out;
}

const at = { timestamp: "2026-12-01T10:00:00.000Z" };
const s = { tagId: "123456789", apiToken: "mt".padEnd(30, "x") };

export const fixtures = [
  {
    name: "B218 a purchase is custom with msclkid unhyphened and email without dots or tag, phone and user id hashed",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      userId: "u1",
      ...at,
      traits: { email: "Ann.Lee+promo@Shop.Example", phone: "(425) 555-1234" },
      properties: {
        order_id: "o-1",
        revenue: 20,
        currency: "usd",
        products: [{ product_id: "sku-1", price: 10, quantity: 2, name: "Sock" }],
      },
      context: {
        ip: "203.0.113.9",
        userAgent: "Mozilla/5.0",
        page: { url: "https://shop.example/thanks" },
        clickIds: { msclkid: "dd4afccc-b1c9-4a4c-ad95-44dd7e5006ab" },
      },
    },
    country: "US",
    expected: {
      eventType: "custom",
      eventId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      eventName: "purchase",
      eventTime: 1796119200,
      eventSourceUrl: "https://shop.example/thanks",
      userData: {
        em: "4f1de18d1c7e85c0bc5f6cc04db5a11b479cf02e0899dc6cb3cf8ac62b76fc58",
        ph: "c59475d96e9f01d7d18d06cfad84dd02333207f02c0c2c5663ef2782cda0390e",
        externalId: "bb82030dbc2bcaba32a90bf2e207a84a856fc5f033b77c480836ab6f77f40f19",
        msclkid: "dd4afcccb1c94a4cad9544dd7e5006ab",
        clientIpAddress: "203.0.113.9",
        clientUserAgent: "Mozilla/5.0",
      },
      customData: {
        value: 20,
        currency: "USD",
        transactionId: "o-1",
        items: [{ id: "sku-1", quantity: 2, price: 10, name: "Sock" }],
      },
    },
  },
  {
    name: "B218 a page view from an ad click is a pageLoad with its address",
    settings: s,
    event: {
      type: "page",
      messageId: "m-2",
      anonymousId: "a1",
      ...at,
      context: {
        ip: "203.0.113.9",
        page: { url: "https://shop.example/", title: "Shop", referrer: "https://www.bing.com/" },
        clickIds: { msclkid: "dd4afcccb1c94a4cad9544dd7e5006ab" },
      },
    },
    expected: {
      eventType: "pageLoad",
      eventId: "m-2",
      eventTime: 1796119200,
      eventSourceUrl: "https://shop.example/",
      referrerUrl: "https://www.bing.com/",
      pageTitle: "Shop",
      userData: { msclkid: "dd4afcccb1c94a4cad9544dd7e5006ab", clientIpAddress: "203.0.113.9" },
    },
  },
  {
    name: "B218 an anonymous page view with nothing to match on is skipped",
    settings: s,
    event: {
      type: "page",
      messageId: "m-3",
      anonymousId: "a1",
      ...at,
      context: { ip: "203.0.113.9", page: { url: "https://shop.example/" } },
    },
    expected: null,
  },
];
