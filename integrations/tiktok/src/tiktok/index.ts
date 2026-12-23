import { z } from "zod";
import { defineDestination, retryAfter, type Issue, type Result } from "@olanva/plugin-kit";
import { mapTikTok, offlineSkip, TIKTOK_EVENTS, type TikTokEvent, type TikTokSettings } from "./map.js";

const TRACK = "https://business-api.tiktok.com/open_api/v1.3/event/track/";
// Rate limits and time-outs. Every code from 50000 up is TikTok's own trouble.
const TEMPORARY = new Set([40016, 40100, 40133, 40700]);
// The access token is wrong, ended or was taken back.
const BAD_TOKEN = new Set([40104, 40105]);

const settings: z.ZodType<TikTokSettings> = z.object({
  pixelCode: z
    .string()
    .regex(/^[A-Z0-9]{10,40}$/, "the pixel code, capital letters and digits")
    .meta({
      title: "Pixel code",
      description: "In TikTok Events Manager under Web events. Capital letters and digits.",
    }),
  accessToken: z.string().min(20).meta({
    title: "Access token",
    description: "In TikTok Events Manager, the pixel's Settings tab: Generate access token.",
  }),
  crmEventSetId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{4,40}$/)
    .optional()
    .meta({
      title: "CRM event set id",
      description: "Optional. In TikTok Events Manager under CRM events, for leads and deals from a connected CRM.",
    }),
  offlineEventSetId: z
    .string()
    .regex(/^[0-9]{4,40}$/, "the offline event set's id, digits only")
    .optional()
    .meta({
      title: "Offline event set id",
      description:
        "Optional. For sales in a store or by phone. In TikTok Events Manager, choose Connect data source, then Offline. The id is under its name.",
    }),
  offlineAccessToken: z.string().min(20).optional().meta({
    title: "Offline event set's access token",
    description: "Only if it has its own. In the offline event set's Settings tab: Generate access token.",
  }),
});

// Not verified against a live TikTok pixel. Built from the docs read 2026-12-21 (prd/research.md).
export const tiktok = defineDestination<TikTokSettings>({
  name: "tiktok",
  title: "TikTok",
  category: "ads",
  purchase: { event: "Purchase", names: TIKTOK_EVENTS },
  settings,
  secrets: ["accessToken", "offlineAccessToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  // A CRM's event needs the CRM event set to go to (B211).
  filter: (e, s) =>
    !(e["context"] as { connector?: { crm?: boolean } } | undefined)?.connector?.crm || !!s.crmEventSetId,
  // A sale made off the site goes to an offline event set, never as a web event, which it is not (B264).
  skip: offlineSkip,
  map: mapTikTok,
  hashed: [
    { path: "user.email", kind: "email" },
    { path: "user.phone", kind: "phone" },
    { path: "user.first_name", kind: "name_plain" },
    { path: "user.last_name", kind: "name_plain" },
    { path: "user.zip_code", kind: "zip" },
    { path: "user.external_id", kind: "id" },
  ],
  // An event borrows the person's email, phone, TikTok lead id and a click from the 90 days
  // before it, the window TikTok matches CRM events in.
  match: {
    clickIds: ["ttclid"],
    cookies: ["_ttp"],
    profile: { clickWindowMs: 90 * 86_400_000, ids: ["email", "phone", "tiktok_lead_id"] },
  },
  testMode: "test_event_code",
  guide: [
    "In TikTok Events Manager, open Web events and pick your pixel. The pixel code is under its name.",
    "Open its Settings tab and choose Generate access token under Events API. Copy it.",
    "Paste both here. TikTok has no way to check a token without an event, so send a test with a test code from its Test events tab.",
  ],
  validate(payload) {
    const p = payload as TikTokEvent;
    const issues: Issue[] = [];
    if (!p.event || p.event.length > 100)
      issues.push({ field: "event", message: "an event name of 1 to 100 characters" });
    if (!p.lead && !p.offline && !p.page?.url)
      issues.push({ field: "page.url", message: "a web event needs the page address" });
    if (p.event === "Purchase" && (p.properties?.["value"] === undefined || !p.properties?.["currency"]))
      issues.push({ field: "properties.value", message: "a purchase needs a value and a currency" });
    return issues;
  },
  // TikTok states no age limit for web events. Kept to 7 days until verified.
  maxEventAgeMs: 7 * 86_400_000,
  // How far back TikTok looks to match an offline sale (prd/research.md).
  offlineMaxEventAgeMs: { store: 28 * 86_400_000, phone: 28 * 86_400_000, other: 28 * 86_400_000 },
  // CRM events older than 90 days are not matched (prd/research.md).
  crmMaxEventAgeMs: 90 * 86_400_000,
  sentLabel: "received by TikTok",
  errors: [
    {
      match: /access[ _-]?token/i,
      field: "accessToken",
      fix: "Generate a new access token in TikTok Events Manager, under the pixel's Settings tab.",
    },
    {
      match: /pixel|event_source_id/i,
      field: "pixelCode",
      fix: "Check the pixel code in TikTok Events Manager under Web events.",
    },
  ],
  browser: true,
  csp: () => {
    const hosts = ["analytics.tiktok.com", "analytics-ipv6.tiktokw.us"];
    return { "script-src": hosts, "img-src": hosts, "connect-src": hosts };
  },
  server: {
    // TikTok takes up to 1,000 a request and recommends under 100.
    batchSize: 100,
    // One request per event source: web events under the pixel, a CRM's and offline sales under their event sets.
    async send(payloads, s, ctx) {
      const sources = (payloads as TikTokEvent[]).map((p) => (p.lead ? "crm" : p.offline ? "offline" : "web"));
      const under = { web: s.pixelCode, crm: s.crmEventSetId, offline: s.offlineEventSetId };
      const post = async (source: keyof typeof under, data: unknown[]): Promise<Result> => {
        try {
          const res = await ctx.fetch(TRACK, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "access-token": (source === "offline" && s.offlineAccessToken) || s.accessToken,
            },
            body: JSON.stringify({
              event_source: source,
              event_source_id: under[source],
              data,
              ...(ctx.test?.code && { test_event_code: ctx.test.code }),
            }),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return await tiktokResult(res, ctx.now());
        } catch (err) {
          return { ok: false, retryable: true, error: { message: `could not reach TikTok: ${String(err)}` } };
        }
      };
      const answers = new Map<string, Result>();
      for (const source of new Set(sources))
        answers.set(
          source,
          await post(
            source,
            (payloads as TikTokEvent[]).filter((_, i) => sources[i] === source).map(({ offline: _, ...p }) => p),
          ),
        );
      return sources.map((source) => answers.get(source)!);
    },
  },
});

// TikTok's code decides, even on HTTP 200 (any code but 0 is a failure).
async function tiktokResult(res: Response, now: Date): Promise<Result> {
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON, keep the text
  }
  const code = typeof body?.code === "number" ? body.code : undefined;
  if (res.ok && code === 0) return { ok: true, response: body };
  const retryable =
    res.status >= 500 || res.status === 429 || (code !== undefined && (TEMPORARY.has(code) || code >= 50000));
  const after = res.status === 429 ? retryAfter(res.headers.get("retry-after"), now) : undefined;
  return {
    ok: false,
    retryable,
    ...(code !== undefined && BAD_TOKEN.has(code) && { signIn: true }),
    ...(after && { retryAfter: after }),
    error: { message: body?.message ?? `HTTP ${res.status}`, status: res.status, body },
  };
}

const H = {
  ann: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5",
  usPhone: "36a2cef4ff9bf7a1abd2a93359136b870393be4106e6c5d19b72ff564f9deca4",
  u1: "bb82030dbc2bcaba32a90bf2e207a84a856fc5f033b77c480836ab6f77f40f19",
};
const s = { pixelCode: "C9ABCDEF1234567890", accessToken: "tt".padEnd(30, "x") };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };

export const fixtures = [
  {
    name: "B264 a sale made off the site is never sent as a web event",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "off-1",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { order_id: "S-1", value: 80, currency: "USD" },
      context: { offline: "store" },
    },
    expected: null,
  },
  {
    name: "B264 a store sale goes to the offline event set, matched by email and phone alone",
    settings: { ...s, offlineEventSetId: "7481671978261495824" },
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "off-2",
      userId: "u1",
      ...at,
      properties: { order_id: "S-1", value: 80, currency: "USD" },
      context: {
        offline: "store",
        traits: { email: "Ann@Shop.Example", phone: "(415) 555-0123" },
        clickIds: { ttclid: "E.C.P.abc" },
      },
    },
    country: "US",
    expected: {
      event: "Purchase",
      event_time: 1796119200,
      event_id: "off-2",
      user: { email: H.ann, phone: H.usPhone },
      properties: { value: 80, currency: "USD", order_id: "S-1" },
      offline: true,
    },
  },
  {
    name: "B42 a purchase carries the event id, _ttp and ttclid as they are, and email and phone hashed",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      userId: "u1",
      ...at,
      traits: { email: "Ann@Shop.Example", phone: "(415) 555-0123" },
      properties: {
        order_id: "o-1",
        revenue: 20,
        currency: "usd",
        products: [{ product_id: "sku-1", price: 10, quantity: 2, name: "Sock" }],
      },
      context: {
        ip: "203.0.113.9",
        userAgent: "Mozilla/5.0",
        page: { url: "https://shop.example/thanks", referrer: "https://shop.example/cart" },
        clickIds: { ttclid: "E.C.P.abc" },
        cookies: { _ttp: "2ab3c4" },
      },
    },
    country: "US",
    expected: {
      event: "Purchase",
      event_time: 1796119200,
      event_id: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      user: {
        email: H.ann,
        phone: H.usPhone,
        external_id: H.u1,
        ttclid: "E.C.P.abc",
        ttp: "2ab3c4",
        ip: "203.0.113.9",
        user_agent: "Mozilla/5.0",
      },
      page: { url: "https://shop.example/thanks", referrer: "https://shop.example/cart" },
      properties: {
        value: 20,
        currency: "USD",
        order_id: "o-1",
        content_type: "product",
        contents: [{ content_id: "sku-1", price: 10, quantity: 2, content_name: "Sock" }],
      },
    },
  },
  {
    name: "B128 and B56 a search under Global Privacy Control goes as Search with Limited Data Use",
    settings: s,
    event: {
      type: "track",
      event: "Products Searched",
      messageId: "m-2",
      anonymousId: "a1",
      ...at,
      properties: { query: "red socks", url: "https://shop.example/search" },
      context: { consent: { purposes: ["marketing"], signals: { gpc: true } } },
    },
    expected: {
      event: "Search",
      event_time: 1796119200,
      event_id: "m-2",
      user: {},
      page: { url: "https://shop.example/search" },
      properties: { search_string: "red socks" },
      limited_data_use: true,
    },
  },
  {
    name: "a page has nothing to send from the server",
    settings: s,
    event: { type: "page", messageId: "m-3", anonymousId: "a1" },
    expected: null,
  },
];
