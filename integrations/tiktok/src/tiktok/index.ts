import { z } from "zod";
import { defineDestination, retryAfter, type Issue, type Result } from "@fluxwren/plugin-kit";
import { offlineOf } from "@fluxwren/plugin-kit/standard";
import { mapTikTok, TIKTOK_EVENTS, type TikTokEvent, type TikTokSettings } from "./map.js";

const TRACK = "https://business-api.tiktok.com/open_api/v1.3/event/track/";
// Rate limited, system error, system error, maintenance.
const TEMPORARY = new Set([40100, 50000, 50002, 60001]);

const settings: z.ZodType<TikTokSettings> = z.object({
  pixelCode: z.string().regex(/^[A-Z0-9]{10,40}$/, "the pixel code, capital letters and digits").meta({ title: "Pixel code", description: "In TikTok Events Manager under Web events. Capital letters and digits." }),
  accessToken: z.string().min(20).meta({ title: "Access token", description: "In TikTok Events Manager, the pixel's Settings tab: Generate access token." }),
  crmEventSetId: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/).optional().meta({ title: "CRM event set id", description: "Optional. In TikTok Events Manager under CRM events, for leads and deals from a connected CRM (B211)." }),
});

// Not verified against a live TikTok pixel. Built from the docs read 2026-12-21 (prd/research.md).
export const tiktok = defineDestination<TikTokSettings>({
  name: "tiktok",
  title: "TikTok",
  category: "ads",
  purchase: { event: "Purchase", names: TIKTOK_EVENTS },
  settings,
  secrets: ["accessToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  // A CRM's event needs the CRM event set to go to (B211).
  filter: (e, s) => !(e["context"] as { connector?: { crm?: boolean } } | undefined)?.connector?.crm || !!s.crmEventSetId,
  // TikTok takes a sale made off the site through an offline event set, which its docs describe
  // where they could not be read. Never sent as a web event, which it is not (B264).
  skip: (e) => (offlineOf(e) ? "Fluxwren can't send TikTok sales made off your site yet" : undefined),
  map: mapTikTok,
  hashed: [
    { path: "user.email", kind: "email" },
    { path: "user.phone", kind: "phone" },
    { path: "user.external_id", kind: "id" },
  ],
  // A CRM's event borrows the person's email, phone, TikTok lead id and a click from the 90 days
  // before it, the window TikTok matches CRM events in.
  match: { clickIds: ["ttclid"], cookies: ["_ttp"], profile: { clickWindowMs: 90 * 86_400_000, ids: ["email", "phone", "tiktok_lead_id"] } },
  testMode: "test_event_code",
  guide: [
    "In TikTok Events Manager, open Web events and pick your pixel. The pixel code is under its name.",
    "Open its Settings tab and choose Generate access token under Events API. Copy it.",
    "Paste both here. TikTok has no way to check a token without an event, so send a test with a test code from its Test events tab.",
  ],
  validate(payload) {
    const p = payload as TikTokEvent;
    const issues: Issue[] = [];
    if (!p.event || p.event.length > 100) issues.push({ field: "event", message: "an event name of 1 to 100 characters" });
    if (!p.lead && !p.page?.url) issues.push({ field: "page.url", message: "a web event needs the page address" });
    if (p.event === "Purchase" && (p.properties?.["value"] === undefined || !p.properties?.["currency"])) issues.push({ field: "properties.value", message: "a purchase needs a value and a currency" });
    return issues;
  },
  // TikTok states no age limit for web events (28 days for offline ones). Kept to 7 days until verified.
  maxEventAgeMs: 7 * 86_400_000,
  // CRM events older than 90 days are not matched (prd/research.md).
  crmMaxEventAgeMs: 90 * 86_400_000,
  sentLabel: "received by TikTok",
  errors: [
    { match: /access[ _-]?token/i, field: "accessToken", fix: "Generate a new access token in TikTok Events Manager, under the pixel's Settings tab." },
    { match: /pixel|event_source_id/i, field: "pixelCode", fix: "Check the pixel code in TikTok Events Manager under Web events." },
  ],
  browser: true,
  csp: () => {
    const hosts = ["analytics.tiktok.com", "analytics-ipv6.tiktokw.us"];
    return { "script-src": hosts, "img-src": hosts, "connect-src": hosts };
  },
  server: {
    // TikTok takes up to 1,000 a request and recommends under 100.
    batchSize: 100,
    // One request per event source: web events under the pixel, a CRM's under its event set.
    async send(payloads, s, ctx) {
      const crm = (payloads as TikTokEvent[]).map((p) => p.lead !== undefined);
      const post = async (source: "web" | "crm", data: unknown[]): Promise<Result> => {
        try {
          const res = await ctx.fetch(TRACK, {
            method: "POST",
            headers: { "content-type": "application/json", "access-token": s.accessToken },
            body: JSON.stringify({ event_source: source, event_source_id: source === "crm" ? s.crmEventSetId : s.pixelCode, data, ...(ctx.test?.code && { test_event_code: ctx.test.code }) }),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return await tiktokResult(res, ctx.now());
        } catch (err) {
          return { ok: false, retryable: true, error: { message: `could not reach TikTok: ${String(err)}` } };
        }
      };
      const web = payloads.filter((_, i) => !crm[i]);
      const leads = payloads.filter((_, i) => crm[i]);
      const [w, c] = [web.length ? await post("web", web) : undefined, leads.length ? await post("crm", leads) : undefined];
      return crm.map((isCrm) => (isCrm ? c! : w!));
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
  const retryable = res.status >= 500 || res.status === 429 || (code !== undefined && TEMPORARY.has(code));
  const after = res.status === 429 ? retryAfter(res.headers.get("retry-after"), now) : undefined;
  return { ok: false, retryable, ...(after && { retryAfter: after }), error: { message: body?.message ?? `HTTP ${res.status}`, status: res.status, body } };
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
    event: { type: "track", event: "Order Completed", messageId: "off-1", timestamp: "2026-12-01T10:00:00.000Z", properties: { order_id: "S-1", value: 80, currency: "USD" }, context: { offline: "store" } },
    expected: null,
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
      properties: { order_id: "o-1", revenue: 20, currency: "usd", products: [{ product_id: "sku-1", price: 10, quantity: 2, name: "Sock" }] },
      context: { ip: "203.0.113.9", userAgent: "Mozilla/5.0", page: { url: "https://shop.example/thanks", referrer: "https://shop.example/cart" }, clickIds: { ttclid: "E.C.P.abc" }, cookies: { _ttp: "2ab3c4" } },
    },
    country: "US",
    expected: {
      event: "Purchase",
      event_time: 1796119200,
      event_id: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      user: { email: H.ann, phone: H.usPhone, external_id: H.u1, ttclid: "E.C.P.abc", ttp: "2ab3c4", ip: "203.0.113.9", user_agent: "Mozilla/5.0" },
      page: { url: "https://shop.example/thanks", referrer: "https://shop.example/cart" },
      properties: { value: 20, currency: "USD", order_id: "o-1", content_type: "product", contents: [{ content_id: "sku-1", price: 10, quantity: 2, content_name: "Sock" }] },
    },
  },
  {
    name: "B128 and B56 a search under Global Privacy Control goes as Search with Limited Data Use",
    settings: s,
    event: { type: "track", event: "Products Searched", messageId: "m-2", anonymousId: "a1", ...at, properties: { query: "red socks", url: "https://shop.example/search" }, context: { consent: { purposes: ["marketing"], signals: { gpc: true } } } },
    expected: { event: "Search", event_time: 1796119200, event_id: "m-2", user: {}, page: { url: "https://shop.example/search" }, properties: { search_string: "red socks" }, limited_data_use: true },
  },
  {
    name: "a page has nothing to send from the server",
    settings: s,
    event: { type: "page", messageId: "m-3", anonymousId: "a1" },
    expected: null,
  },
];
