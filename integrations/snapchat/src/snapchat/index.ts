import { z } from "zod";
import { commerce, contact, offlineOf } from "@olanva/plugin-kit/standard";
import { defineDestination, retryAfter, type Issue, type Result, type RoutedEvent } from "@olanva/plugin-kit";

// Field names from Snap's Conversions API v3 pages (prd/research.md, read 2026-12-22).
const BASE = "https://tr.snapchat.com/v3";

type SnapSettings = { pixelId: string; accessToken: string };

type SnapEvent = {
  event_name: string;
  event_time: number;
  event_id: string;
  action_source: "WEB" | "OFFLINE";
  event_source_url?: string;
  user_data: Record<string, unknown>;
  custom_data?: Record<string, unknown>;
  data_processing_options?: string[];
};

// The standard vocabulary as Snap's event names (B232). Snap takes no names of its own choosing.
const SNAP_EVENTS: Record<string, string> = {
  "Products Searched": "SEARCH",
  "Product List Viewed": "LIST_VIEW",
  "Product Viewed": "VIEW_CONTENT",
  "Product Added": "ADD_CART",
  "Product Added to Wishlist": "ADD_TO_WISHLIST",
  "Checkout Started": "START_CHECKOUT",
  "Payment Info Entered": "ADD_BILLING",
  "Order Completed": "PURCHASE",
  "Signed Up": "SIGN_UP",
  "Trial Started": "START_TRIAL",
  "Subscription Started": "SUBSCRIBE",
};

// Names a rule's `as` may give, from Snap's list of web events.
const SNAP_NAMES = new Set([
  ...Object.values(SNAP_EVENTS),
  "PAGE_VIEW",
  "SAVE",
  "LOGIN",
  "SHARE",
  "RESERVE",
  "RATE",
  "INVITE",
  "AD_CLICK",
  "AD_VIEW",
  "CUSTOM_EVENT_1",
  "CUSTOM_EVENT_2",
  "CUSTOM_EVENT_3",
  "CUSTOM_EVENT_4",
  "CUSTOM_EVENT_5",
]);

const nameOf = (e: RoutedEvent): string | undefined =>
  e.type === "page"
    ? "PAGE_VIEW"
    : e.type === "track"
      ? (SNAP_EVENTS[String(e.event)] ?? (SNAP_NAMES.has(String(e.event)) ? String(e.event) : undefined))
      : undefined;

function mapSnap(e: RoutedEvent): SnapEvent | null {
  const name = nameOf(e);
  if (!name) return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const who = contact(ev);
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const url = (props["url"] ?? ctx["page"]?.["url"]) as string | undefined;
  const user_data: Record<string, unknown> = {
    ...(who.email && { em: who.email }),
    ...(who.phone && { ph: who.phone }),
    ...(who.firstName && { fn: who.firstName }),
    ...(who.lastName && { ln: who.lastName }),
    ...(who.city && { ct: who.city }),
    ...(who.state && { st: who.state }),
    ...(who.zip && { zp: who.zip }),
    ...(who.country && { country: who.country }),
    // A user id only. An anonymous id may be ephemeral and is never an external id (D14).
    ...(typeof ev["userId"] === "string" && { external_id: ev["userId"] }),
    ...(ctx["ip"] && { client_ip_address: ctx["ip"] }),
    ...(ctx["userAgent"] && { client_user_agent: ctx["userAgent"] }),
    ...(ctx["clickIds"]?.["ScCid"] && { sc_click_id: ctx["clickIds"]["ScCid"] }),
    // Only the pixel's own cookie, never one made up here.
    ...(ctx["cookies"]?.["_scid"] && { sc_cookie1: ctx["cookies"]["_scid"] }),
  };
  const offline = offlineOf(ev);
  const c = commerce(props);
  const products = c.products.filter((p) => p.id);
  const custom_data: Record<string, unknown> = {
    ...(c.value !== undefined && { value: c.value }),
    ...(c.currency && { currency: c.currency }),
    ...(c.orderId && { order_id: c.orderId }),
    ...(c.query && { search_string: c.query }),
    ...(products.length && {
      content_ids: products.map((p) => p.id),
      contents: products.map((p) => ({
        id: p.id,
        ...(p.quantity !== undefined && { quantity: p.quantity }),
        ...(p.price !== undefined && { item_price: p.price }),
      })),
      num_items: String(products.reduce((n, p) => n + (p.quantity ?? 1), 0)),
    }),
  };
  // B56: Global Privacy Control as limited use.
  const lmu = ctx["consent"]?.["signals"]?.["gpc"] === true;
  return {
    event_name: name,
    event_time: Number.isNaN(at) ? Date.now() : at,
    event_id: e.messageId,
    action_source: url && !offline ? "WEB" : "OFFLINE",
    ...(url && !offline && { event_source_url: url }),
    user_data,
    ...(Object.keys(custom_data).length && { custom_data }),
    ...(lmu && { data_processing_options: ["LMU"] }),
  };
}

const settings: z.ZodType<SnapSettings> = z.object({
  pixelId: z
    .string()
    .regex(/^[A-Za-z0-9-]{8,64}$/, "the pixel id, as Snap shows it in Events Manager")
    .meta({ title: "Pixel id", description: "Your Snap Pixel's id, from Snap Events Manager." }),
  accessToken: z.string().min(20).meta({
    title: "Access token",
    description: "In Snap Ads Manager, Business Details, under Conversions API Tokens.",
  }),
});

// Not verified against a live Snap pixel. Built from the docs read 2026-12-22 (prd/research.md).
export const snapchat = defineDestination<SnapSettings>({
  name: "snapchat",
  title: "Snapchat",
  category: "ads",
  purchase: { event: "PURCHASE", names: SNAP_EVENTS },
  names: [...SNAP_NAMES],
  settings,
  secrets: ["accessToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  skip: (e) =>
    e.type === "track" && !nameOf(e)
      ? `Snapchat has no event for ${String(e.event)}. Choose one of its names for it under Events sent`
      : undefined,
  map: mapSnap,
  hashed: [
    { path: "user_data.em", kind: "email" },
    { path: "user_data.ph", kind: "phone_digits" },
    { path: "user_data.fn", kind: "name_plain" },
    { path: "user_data.ln", kind: "name_plain" },
    { path: "user_data.ct", kind: "city" },
    { path: "user_data.st", kind: "state" },
    { path: "user_data.zp", kind: "zip" },
    { path: "user_data.country", kind: "country" },
    { path: "user_data.external_id", kind: "id" },
  ],
  match: {
    clickIds: ["ScCid"],
    cookies: ["_scid"],
    profile: { clickWindowMs: 28 * 86_400_000, ids: ["email", "phone"] },
  },
  testMode: "validation_endpoint",
  guide: [
    "Copy the id of the Snap Pixel your site uses, from Snap Events Manager.",
    "In Snap Ads Manager, open Business Details. Under Conversions API Tokens, choose Generate Token and copy it. This needs an organization admin.",
    "Paste both here, then send a test. Snap checks the test events without counting them.",
  ],
  validate(payload) {
    const p = payload as SnapEvent;
    const issues: Issue[] = [];
    const u = p.user_data;
    if (p.action_source === "WEB" && !u["em"] && !u["ph"] && !(u["client_ip_address"] && u["client_user_agent"])) {
      issues.push({
        field: "user_data",
        message: "a web event needs an email, a phone, or the visitor's IP address with their user agent",
      });
    }
    if (p.event_name === "PURCHASE" && (p.custom_data?.["value"] === undefined || !p.custom_data?.["currency"]))
      issues.push({ field: "custom_data.value", message: "a purchase needs a value and a currency" });
    return issues;
  },
  // event_time cannot be more than 7 days in the past.
  maxEventAgeMs: 7 * 86_400_000,
  // Web and app events only. Snap warns past 62 days for offline ones, and still takes them.
  offlineMaxEventAgeMs: { store: 62 * 86_400_000, phone: 62 * 86_400_000, other: 62 * 86_400_000 },
  sentLabel: "received by Snapchat",
  errors: [
    {
      match: /token|unauthori[sz]ed|HTTP 401|HTTP 403/i,
      field: "accessToken",
      fix: "Generate a new token in Snap Ads Manager, Business Details, under Conversions API Tokens.",
    },
    { match: /pixel|HTTP 404/i, field: "pixelId", fix: "Check the pixel id in Snap Events Manager." },
  ],
  server: {
    // Snap takes up to 2,000 a request.
    batchSize: 1000,
    // A test goes to the validate endpoint, which checks events without counting them (B232).
    async send(payloads, s, ctx) {
      const url = `${BASE}/${encodeURIComponent(s.pixelId)}/events${ctx.test ? "/validate" : ""}?access_token=${encodeURIComponent(s.accessToken)}`;
      try {
        const res = await ctx.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: payloads }),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return await snapResults(res, payloads.length, ctx.now(), !!ctx.test);
      } catch (err) {
        return payloads.map(() => ({
          ok: false,
          retryable: true,
          error: { message: `could not reach Snapchat: ${String(err)}` },
        }));
      }
    },
  },
});

// One result per event. Only the validate answer is documented to name refused events, by index
// in event_logs. A live refusal fails the whole batch, and the worker then sends each alone.
async function snapResults(res: Response, n: number, now: Date, validate: boolean): Promise<Result[]> {
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON, keep the text
  }
  if (res.ok && body?.status !== "INVALID") return Array.from({ length: n }, () => ({ ok: true, response: body }));
  const logs =
    validate && Array.isArray(body?.event_logs)
      ? (body.event_logs as { event?: number; status?: string; errors?: { error_msgs?: string[] } }[])
      : [];
  const named = new Map(
    logs
      .filter((l) => typeof l.event === "number" && l.status !== "VALID")
      .map((l) => [l.event!, l.errors?.error_msgs?.join("; ") || "refused"]),
  );
  const retryable = res.status >= 500 || res.status === 429;
  const after = res.status === 429 ? retryAfter(res.headers.get("retry-after"), now) : undefined;
  const message =
    (typeof body?.reason === "string" && body.reason) ||
    (typeof body?.message === "string" && body.message) ||
    `HTTP ${res.status}`;
  return Array.from({ length: n }, (_, i): Result => {
    if (named.size && !named.has(i)) return { ok: true, response: body };
    return {
      ok: false,
      retryable,
      ...(after && { retryAfter: after }),
      error: { message: named.get(i) ?? message, status: res.status, body },
    };
  });
}

// SHA-256 of the normalised values, as Snap receives them.
const H = {
  ann: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5",
  usPhone: "413ba75461ab5f99d36820e561ea97e2bd80f9cb586f7ecea6cf4c496518950a",
  u1: "bb82030dbc2bcaba32a90bf2e207a84a856fc5f033b77c480836ab6f77f40f19",
};
const s = { pixelId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890", accessToken: "snap".padEnd(40, "x") };
const visitor = { client_ip_address: "203.0.113.9", client_user_agent: "Mozilla/5.0 (Macintosh)" };
const web = { ip: "203.0.113.9", userAgent: "Mozilla/5.0 (Macintosh)", page: { url: "https://shop.example/p/1" } };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };

export const fixtures = [
  {
    name: "B264 a sale in a store is an offline one, with no page",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "off-1",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { order_id: "S-1", value: 80, currency: "USD" },
      context: { ...web, offline: "store" },
    },
    expected: {
      event_name: "PURCHASE",
      event_time: 1796119200000,
      event_id: "off-1",
      action_source: "OFFLINE",
      user_data: visitor,
      custom_data: { value: 80, currency: "USD", order_id: "S-1" },
    },
  },
  {
    name: "B232 a purchase carries the event id, time in ms, the Snap click id and cookie, and hashed email, phone and user id",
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
        clickIds: { ScCid: "abc-123" },
        cookies: { _scid: "scid-cookie" },
      },
    },
    country: "US",
    expected: {
      event_name: "PURCHASE",
      event_time: 1796119200000,
      event_id: "m-1",
      action_source: "WEB",
      event_source_url: "https://shop.example/p/1",
      user_data: {
        em: H.ann,
        ph: H.usPhone,
        external_id: H.u1,
        ...visitor,
        sc_click_id: "abc-123",
        sc_cookie1: "scid-cookie",
      },
      custom_data: {
        value: 59.5,
        currency: "USD",
        order_id: "o-1",
        content_ids: ["sku-1", "sku-2"],
        contents: [
          { id: "sku-1", quantity: 2, item_price: 20 },
          { id: "sku-2", item_price: 19.5 },
        ],
        num_items: "3",
      },
    },
  },
  {
    name: "B232 and B56 a page view under Global Privacy Control goes as PAGE_VIEW with limited use",
    settings: s,
    event: {
      type: "page",
      messageId: "m-2",
      anonymousId: "a1",
      ...at,
      context: { ...web, consent: { purposes: ["marketing"], signals: { gpc: true } } },
    },
    expected: {
      event_name: "PAGE_VIEW",
      event_time: 1796119200000,
      event_id: "m-2",
      action_source: "WEB",
      event_source_url: "https://shop.example/p/1",
      user_data: visitor,
      data_processing_options: ["LMU"],
    },
  },
  {
    name: "B232 a rule's Snap name goes as it is",
    settings: s,
    event: { type: "track", event: "CUSTOM_EVENT_1", messageId: "m-3", anonymousId: "a1", ...at, context: web },
    expected: {
      event_name: "CUSTOM_EVENT_1",
      event_time: 1796119200000,
      event_id: "m-3",
      action_source: "WEB",
      event_source_url: "https://shop.example/p/1",
      user_data: visitor,
    },
  },
  {
    name: "B232 an event Snap has no name for is skipped",
    settings: s,
    event: { type: "track", event: "Lead Created", messageId: "m-4", anonymousId: "a1", ...at, context: web },
    expected: null,
  },
];
