import { z } from "zod";
import { commerce, contact, offlineOf } from "@olanva/plugin-kit/standard";
import { defineDestination, retryAfter, type Issue, type Result, type RoutedEvent } from "@olanva/plugin-kit";

// Field names from Pinterest's v5 OpenAPI, events/create (prd/research.md, read 2026-12-22).
const API = "https://api.pinterest.com/v5";

type PinterestSettings = { adAccountId: string; accessToken: string };

type PinterestEvent = {
  event_name: string;
  action_source: "web" | "offline";
  event_time: number;
  event_id: string;
  event_source_url?: string;
  opt_out?: boolean;
  user_data: Record<string, unknown>;
  custom_data?: Record<string, unknown>;
};

// The standard vocabulary as Pinterest's event names (B233). Its purchase is checkout.
const PINTEREST_EVENTS: Record<string, string> = {
  "Products Searched": "search",
  "Product List Viewed": "view_category",
  "Product Viewed": "view_content",
  "Product Added": "add_to_cart",
  "Product Added to Wishlist": "add_to_wishlist",
  "Checkout Started": "initiate_checkout",
  "Payment Info Entered": "add_payment_info",
  "Order Completed": "checkout",
  "Signed Up": "signup",
  "Lead Created": "lead",
  "Trial Started": "start_trial",
  "Subscription Started": "subscribe",
};

// Names a rule's `as` may give, from Pinterest's list of web events.
const PINTEREST_NAMES = new Set([
  ...Object.values(PINTEREST_EVENTS),
  "page_visit",
  "contact",
  "custom",
  "customize_product",
  "find_location",
  "schedule",
  "submit_application",
  "watch_video",
]);

const nameOf = (e: RoutedEvent): string | undefined =>
  e.type === "page"
    ? "page_visit"
    : e.type === "track"
      ? (PINTEREST_EVENTS[String(e.event)] ?? (PINTEREST_NAMES.has(String(e.event)) ? String(e.event) : undefined))
      : undefined;

const text = (n: number) => String(n);

function mapPinterest(e: RoutedEvent): PinterestEvent | null {
  const name = nameOf(e);
  if (!name) return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const who = contact(ev);
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const url = (props["url"] ?? ctx["page"]?.["url"]) as string | undefined;
  // The tag's own cookie first, then the landing page's click id.
  const click = ctx["cookies"]?.["_epik"] ?? ctx["clickIds"]?.["epik"];
  const user_data: Record<string, unknown> = {
    ...(who.email && { em: [who.email] }),
    ...(who.phone && { ph: [who.phone] }),
    ...(who.firstName && { fn: [who.firstName] }),
    ...(who.lastName && { ln: [who.lastName] }),
    ...(who.city && { ct: [who.city] }),
    ...(who.state && { st: [who.state] }),
    ...(who.zip && { zp: [who.zip] }),
    ...(who.country && { country: [who.country] }),
    // A user id only. An anonymous id may be ephemeral and is never an external id (D14).
    ...(typeof ev["userId"] === "string" && { external_id: [ev["userId"]] }),
    ...(ctx["ip"] && { client_ip_address: ctx["ip"] }),
    ...(ctx["userAgent"] && { client_user_agent: ctx["userAgent"] }),
    ...(typeof click === "string" && click && { click_id: click }),
  };
  const c = commerce(props);
  const products = c.products.filter((p) => p.id);
  const custom_data: Record<string, unknown> = {
    // Pinterest takes money as text.
    ...(c.value !== undefined && { value: text(c.value) }),
    ...(c.currency && { currency: c.currency }),
    ...(c.orderId && { order_id: c.orderId }),
    ...(c.query && { search_string: c.query }),
    ...(products.length && {
      content_ids: products.map((p) => p.id),
      contents: products.map((p) => ({
        id: p.id,
        ...(p.quantity !== undefined && { quantity: p.quantity }),
        ...(p.price !== undefined && { item_price: text(p.price) }),
      })),
      num_items: products.reduce((n, p) => n + (p.quantity ?? 1), 0),
    }),
  };
  const web = !!url && !offlineOf(ev);
  // B56: Global Privacy Control as an opt out.
  const optOut = ctx["consent"]?.["signals"]?.["gpc"] === true;
  return {
    event_name: name,
    // Pinterest never matches an offline event with the tag's copy, so only a sale made off the site is one.
    action_source: web ? "web" : "offline",
    event_time: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
    event_id: e.messageId,
    ...(web && { event_source_url: url }),
    ...(optOut && { opt_out: true }),
    user_data,
    ...(Object.keys(custom_data).length && { custom_data }),
  };
}

const settings: z.ZodType<PinterestSettings> = z.object({
  adAccountId: z
    .string()
    .regex(/^\d{1,18}$/, "the ad account id, digits only")
    .meta({ title: "Ad account id", description: "Your Pinterest ad account's id. Digits only." }),
  accessToken: z.string().min(20).meta({
    title: "Conversion access token",
    description: "Generated in Pinterest Ads Manager for the Conversions API.",
  }),
});

// Not verified against a live Pinterest ad account. Built from the OpenAPI read 2026-12-22 (prd/research.md).
export const pinterest = defineDestination<PinterestSettings>({
  name: "pinterest",
  title: "Pinterest",
  category: "ads",
  purchase: { event: "checkout", names: PINTEREST_EVENTS },
  names: [...PINTEREST_NAMES],
  settings,
  secrets: ["accessToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  skip: (e) =>
    e.type === "track" && !nameOf(e)
      ? `Pinterest has no event for ${String(e.event)}. Choose one of its names for it under Events sent`
      : undefined,
  map: mapPinterest,
  hashed: [
    { path: "user_data.em", kind: "email" },
    { path: "user_data.ph", kind: "phone_digits" },
    { path: "user_data.fn", kind: "name" },
    { path: "user_data.ln", kind: "name" },
    { path: "user_data.ct", kind: "city" },
    { path: "user_data.st", kind: "state" },
    { path: "user_data.zp", kind: "zip" },
    { path: "user_data.country", kind: "country" },
    { path: "user_data.external_id", kind: "id" },
  ],
  match: {
    clickIds: ["epik"],
    cookies: ["_epik"],
    profile: { clickWindowMs: 60 * 86_400_000, ids: ["email", "phone"] },
  },
  testMode: "validation_endpoint",
  guide: [
    "Find your ad account's id in Pinterest Ads Manager. It is digits only.",
    "Generate a conversion access token for the Conversions API in Ads Manager. You need to own the ad account, or hold its Admin, Analyst, Audience or Campaign role.",
    "Paste both here, then send a test. Pinterest marks the test events so they don't count.",
  ],
  validate(payload) {
    const p = payload as PinterestEvent;
    const issues: Issue[] = [];
    const u = p.user_data;
    if (!u["em"] && !(u["client_ip_address"] && u["client_user_agent"]))
      issues.push({ field: "user_data", message: "an email, or the visitor's IP address with their user agent" });
    if (p.event_name === "checkout" && (p.custom_data?.["value"] === undefined || !p.custom_data?.["currency"]))
      issues.push({ field: "custom_data.value", message: "a purchase needs a value and a currency" });
    return issues;
  },
  // Pinterest states no age limit. Kept to 7 days, as other ad platforms, until verified.
  maxEventAgeMs: 7 * 86_400_000,
  // A sale in a store is told late more often, and Pinterest doesn't say how late is too late.
  offlineMaxEventAgeMs: { store: 62 * 86_400_000, phone: 62 * 86_400_000, other: 62 * 86_400_000 },
  sentLabel: "received by Pinterest",
  errors: [
    {
      match: /token|authenticat|authoriz|HTTP 401|HTTP 403/i,
      field: "accessToken",
      fix: "Generate a new conversion token in Pinterest Ads Manager, under Conversions API.",
    },
    { match: /ad account|HTTP 404/i, field: "adAccountId", fix: "Check the ad account id in Pinterest Ads Manager." },
  ],
  server: {
    batchSize: 1000,
    async send(payloads, s, ctx) {
      const url = `${API}/ad_accounts/${encodeURIComponent(s.adAccountId)}/events${ctx.test ? "?test=true" : ""}`;
      try {
        const res = await ctx.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${s.accessToken}` },
          body: JSON.stringify({ data: payloads }),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return await pinterestResults(res, payloads.length, ctx.now());
      } catch (err) {
        return payloads.map(() => ({
          ok: false,
          retryable: true,
          error: { message: `could not reach Pinterest: ${String(err)}` },
        }));
      }
    },
  },
});

// One result per event, from the events list Pinterest answers in the order sent (B233).
async function pinterestResults(res: Response, n: number, now: Date): Promise<Result[]> {
  const raw = await res.text();
  let body: any = raw;
  try {
    body = JSON.parse(raw);
  } catch {
    // not JSON, keep the text
  }
  if (res.ok) {
    const events = Array.isArray(body?.events)
      ? (body.events as { status?: string; error_message?: string | null }[])
      : [];
    return Array.from({ length: n }, (_, i): Result => {
      const r = events[i];
      return r?.status === "failed"
        ? { ok: false, retryable: false, error: { message: r.error_message ?? "failed", body: r } }
        : { ok: true, response: r ?? body };
    });
  }
  const retryable = res.status >= 500 || res.status === 429;
  const after = res.status === 429 ? retryAfter(res.headers.get("retry-after"), now) : undefined;
  const message = (typeof body?.message === "string" && body.message) || `HTTP ${res.status}`;
  return Array.from({ length: n }, (): Result => ({
    ok: false,
    retryable,
    ...(after && { retryAfter: after }),
    error: { message, status: res.status, body },
  }));
}

// SHA-256 of the normalised values, as Pinterest receives them.
const H = {
  ann: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5",
  usPhone: "413ba75461ab5f99d36820e561ea97e2bd80f9cb586f7ecea6cf4c496518950a",
  u1: "bb82030dbc2bcaba32a90bf2e207a84a856fc5f033b77c480836ab6f77f40f19",
};
const s = { adAccountId: "549755885175", accessToken: "pina_".padEnd(40, "x") };
const visitor = { client_ip_address: "203.0.113.9", client_user_agent: "Mozilla/5.0 (Macintosh)" };
const web = { ip: "203.0.113.9", userAgent: "Mozilla/5.0 (Macintosh)", page: { url: "https://shop.example/p/1" } };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };

export const fixtures = [
  {
    name: "B233 a purchase goes as checkout with the event id, time in seconds, the tag's cookie as click id, money as text, and hashed lists",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "m-1",
      userId: "u1",
      ...at,
      properties: {
        order_id: "o-1",
        revenue: 59.5,
        currency: "usd",
        products: [
          { product_id: "sku-1", price: 20, quantity: 2 },
          { product_id: "sku-2", price: 19.5 },
        ],
      },
      context: {
        ...web,
        traits: { email: "  Ann@Shop.Example ", phone: "(415) 555-0123" },
        clickIds: { epik: "from-url" },
        cookies: { _epik: "from-cookie" },
      },
    },
    country: "US",
    expected: {
      event_name: "checkout",
      action_source: "web",
      event_time: 1796119200,
      event_id: "m-1",
      event_source_url: "https://shop.example/p/1",
      user_data: { em: [H.ann], ph: [H.usPhone], external_id: [H.u1], ...visitor, click_id: "from-cookie" },
      custom_data: {
        value: "59.5",
        currency: "USD",
        order_id: "o-1",
        content_ids: ["sku-1", "sku-2"],
        contents: [
          { id: "sku-1", quantity: 2, item_price: "20" },
          { id: "sku-2", item_price: "19.5" },
        ],
        num_items: 3,
      },
    },
  },
  {
    name: "B233 and B56 a page view under Global Privacy Control goes as page_visit, opted out, with the landing click id",
    settings: s,
    event: {
      type: "page",
      messageId: "m-2",
      anonymousId: "a1",
      ...at,
      context: { ...web, clickIds: { epik: "from-url" }, consent: { purposes: ["marketing"], signals: { gpc: true } } },
    },
    expected: {
      event_name: "page_visit",
      action_source: "web",
      event_time: 1796119200,
      event_id: "m-2",
      event_source_url: "https://shop.example/p/1",
      opt_out: true,
      user_data: { ...visitor, click_id: "from-url" },
    },
  },
  {
    name: "B233 an event Pinterest has no name for is skipped",
    settings: s,
    event: { type: "track", event: "Order Refunded", messageId: "m-3", anonymousId: "a1", ...at, context: web },
    expected: null,
  },
];
