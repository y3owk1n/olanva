import { z } from "zod";
import {
  defineDestination,
  dropBlamed,
  resultFromResponse,
  type Issue,
  type Plugin,
  type Result,
  type RoutedEvent,
} from "@olanva/plugin-kit";
import { commerce, contact, offlineOf } from "@olanva/plugin-kit/standard";

// Reddit's Conversions API v3. Its own docs refuse automated reading, so the fields are from Segment's integration,
// which is in use (action-destinations, reddit-conversions-api/v3, read 2026-12-23). Not verified against a live pixel.
const API = "https://ads-api.reddit.com/api/v3";

type RedditSettings = { pixelId: string; accessToken: string };
type RedditEvent = {
  event_at: number;
  action_source: "WEBSITE" | "PHYSICAL_STORE" | "OTHER";
  event_source_url?: string;
  click_id?: string;
  type: { tracking_type: string; custom_event_name?: string };
  metadata: Record<string, unknown> & { conversion_id: string };
  user?: Record<string, unknown>;
};

// The standard vocabulary as Reddit's event types. Others go as custom events.
const REDDIT_EVENTS: Record<string, string> = {
  "Products Searched": "SEARCH",
  "Product Viewed": "VIEW_CONTENT",
  "Product Added": "ADD_TO_CART",
  "Product Added to Wishlist": "ADD_TO_WISHLIST",
  "Order Completed": "PURCHASE",
  "Lead Created": "LEAD",
  "Signed Up": "SIGN_UP",
};
// Reddit refuses an amount on these.
const NO_VALUE = new Set(["PAGE_VISIT", "VIEW_CONTENT", "SEARCH"]);
const NO_COUNT = new Set([...NO_VALUE, "LEAD", "SIGN_UP"]);

function mapReddit(e: RoutedEvent): RedditEvent | null {
  if (e.type !== "track" && e.type !== "page") return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const type = e.type === "page" ? "PAGE_VISIT" : (REDDIT_EVENTS[String(e.event)] ?? "CUSTOM");
  const who = contact(ev);
  const c = commerce(props);
  const products = c.products.filter((p) => p.id);
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const url = (props["url"] ?? ctx["page"]?.["url"]) as string | undefined;
  const offline = offlineOf(ev);
  const web = !!url && !offline && !ctx["connector"]?.["crm"];
  const click = ctx["clickIds"]?.["rdt_cid"] as string | undefined;
  const user: Record<string, unknown> = {
    ...(who.email && { email: who.email }),
    ...(who.phone && { phone_number: who.phone }),
    // A user id only. An anonymous id may be ephemeral and is never an external id (D14).
    ...(typeof ev["userId"] === "string" && { external_id: ev["userId"] }),
    ...(ctx["ip"] && { ip_address: ctx["ip"] }),
    ...(ctx["userAgent"] && { user_agent: ctx["userAgent"] }),
    // B56: Global Privacy Control as Limited Data Use.
    ...(ctx["consent"]?.["signals"]?.["gpc"] === true && { data_processing_options: { modes: ["LDU"] } }),
  };
  return {
    event_at: Number.isNaN(at) ? Date.now() : at,
    action_source: web ? "WEBSITE" : offline === "store" ? "PHYSICAL_STORE" : "OTHER",
    ...(web && { event_source_url: url }),
    ...(click && { click_id: click }),
    type: {
      tracking_type: type,
      ...(type === "CUSTOM" && { custom_event_name: [...String(e.event)].slice(0, 64).join("") }),
    },
    metadata: {
      conversion_id: e.messageId,
      // Each only with the other.
      ...(!NO_VALUE.has(type) && c.value !== undefined && c.currency && { value: c.value, currency: c.currency }),
      ...(!NO_COUNT.has(type) &&
        products.length && { item_count: products.reduce((n, p) => n + (p.quantity ?? 1), 0) }),
      ...(products.length && {
        products: products.map((p) => ({
          id: p.id,
          ...(p.name && { name: p.name }),
          ...(p.category && { category: p.category }),
          ...(p.quantity !== undefined && { quantity: p.quantity }),
          ...(p.price !== undefined && { item_price: p.price }),
        })),
      }),
    },
    ...(Object.keys(user).length && { user }),
  };
}

const settings: z.ZodType<RedditSettings> = z.object({
  pixelId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_]{4,60}$/, "the pixel id, as Reddit Ads shows it")
    .meta({ title: "Pixel id", description: "In Reddit Ads, Events Manager, beside your pixel." }),
  accessToken: z.string().min(20).meta({
    title: "Conversion access token",
    description: "In Reddit Ads, Events Manager, Conversions API: Generate access token.",
  }),
});

const reddit = defineDestination<RedditSettings>({
  name: "reddit",
  title: "Reddit",
  category: "ads",
  purchase: { event: "PURCHASE", names: REDDIT_EVENTS },
  settings,
  secrets: ["accessToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  map: mapReddit,
  hashed: [
    { path: "user.email", kind: "email_bare" },
    { path: "user.phone_number", kind: "phone" },
    { path: "user.external_id", kind: "id" },
    { path: "user.ip_address", kind: "id" },
  ],
  match: { clickIds: ["rdt_cid"], cookies: [], profile: { clickWindowMs: 28 * 86_400_000, ids: ["email", "phone"] } },
  guide: [
    "In Reddit Ads, open Events Manager and copy your pixel's id.",
    "Under Conversions API, generate an access token. This needs an admin of the ad account.",
    "Paste both here. If Reddit's own pixel is on your site too, take off the events it sends that you send here, or each counts twice.",
  ],
  validate(payload) {
    const p = payload as RedditEvent;
    const issues: Issue[] = [];
    const { data_processing_options: _, ...who } = p.user ?? {};
    if (!p.click_id && !Object.keys(who).length)
      issues.push({ field: "user", message: "a Reddit click, an email, a phone, a user id or an IP address" });
    if (p.metadata["currency"] !== undefined && !/^[A-Z]{3}$/.test(String(p.metadata["currency"])))
      issues.push({ field: "metadata.currency", message: "a currency of three letters, such as USD" });
    return issues;
  },
  // One older than this fails the whole request.
  maxEventAgeMs: 7 * 86_400_000,
  sentLabel: "received by Reddit",
  errors: [
    {
      match: /token|unauthori[sz]ed|forbidden|401|403/i,
      field: "accessToken",
      fix: "Generate a new access token in Reddit Ads, under Events Manager, Conversions API.",
    },
    { match: /pixel|404/i, field: "pixelId", fix: "Check the pixel id in Reddit Ads, under Events Manager." },
  ],
  server: {
    batchSize: 500,
    send: (payloads, s, ctx) =>
      dropBlamed(
        payloads,
        async (events) => {
          try {
            const res = await ctx.fetch(`${API}/pixels/${encodeURIComponent(s.pixelId)}/conversion_events`, {
              method: "POST",
              headers: { "content-type": "application/json", authorization: `Bearer ${s.accessToken}` },
              body: JSON.stringify({ data: { events } }),
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            });
            return await resultFromResponse(res, ctx.now);
          } catch (err) {
            return { ok: false, retryable: true, error: { message: `could not reach Reddit: ${String(err)}` } };
          }
        },
        named,
      ),
  },
});

// The events a refusal names, as in events[2].event_at. One it names none in goes one at a time.
const named = (r: Result) =>
  r.ok || r.retryable
    ? new Set<number>()
    : new Set([...JSON.stringify(r.error.body ?? "").matchAll(/\bevents\W{1,3}(\d+)/g)].map((m) => Number(m[1])));

const s = { pixelId: "a2_abcdef", accessToken: "rd".padEnd(30, "x") };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };
const fixtures = [
  {
    name: "B380 a purchase carries the click, its amount and what was bought, with who and where hashed",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "m-1",
      ...at,
      traits: { email: "Ann.Lee+shop@Shop.Example" },
      properties: {
        value: 40,
        currency: "usd",
        products: [{ product_id: "sku-1", name: "Sock", price: 20, quantity: 2 }],
      },
      context: { userAgent: "Mozilla/5.0", page: { url: "https://shop.example/thanks" }, clickIds: { rdt_cid: "R-1" } },
    },
    expected: {
      event_at: 1796119200000,
      action_source: "WEBSITE",
      event_source_url: "https://shop.example/thanks",
      click_id: "R-1",
      type: { tracking_type: "PURCHASE" },
      metadata: {
        conversion_id: "m-1",
        value: 40,
        currency: "USD",
        item_count: 2,
        products: [{ id: "sku-1", name: "Sock", quantity: 2, item_price: 20 }],
      },
      user: { email: "4f1de18d1c7e85c0bc5f6cc04db5a11b479cf02e0899dc6cb3cf8ac62b76fc58", user_agent: "Mozilla/5.0" },
    },
  },
  {
    name: "B380 a page is a visit, with no amount as Reddit refuses one there",
    settings: s,
    event: {
      type: "page",
      messageId: "m-4",
      ...at,
      properties: { url: "https://shop.example/socks", value: 40, currency: "USD" },
      context: { clickIds: { rdt_cid: "R-1" } },
    },
    expected: {
      event_at: 1796119200000,
      action_source: "WEBSITE",
      event_source_url: "https://shop.example/socks",
      click_id: "R-1",
      type: { tracking_type: "PAGE_VISIT" },
      metadata: { conversion_id: "m-4" },
    },
  },
  {
    name: "B380 a view says what was looked at with no amount, and phone and user id go hashed",
    settings: s,
    event: {
      type: "track",
      event: "Product Viewed",
      messageId: "m-5",
      ...at,
      userId: "u-1",
      traits: { phone: "+1 (415) 555-0100" },
      properties: { product_id: "sku-1", name: "Sock", price: 20, value: 20, currency: "USD" },
      context: { page: { url: "https://shop.example/socks" } },
    },
    expected: {
      event_at: 1796119200000,
      action_source: "WEBSITE",
      event_source_url: "https://shop.example/socks",
      type: { tracking_type: "VIEW_CONTENT" },
      metadata: { conversion_id: "m-5", products: [{ id: "sku-1", name: "Sock", item_price: 20 }] },
      user: {
        phone_number: "40d3f4e02db27d66cf4cfdda506c2c945f115a7955cc8491dda98ce5beabcda0",
        external_id: "a24a7f55f278dd49fb1f99c5507800cb198a5bfe10fe2126cd0b25672152b0da",
      },
    },
  },
  {
    name: "B380 a name Reddit has none for is a custom event, here from a store and under Global Privacy Control",
    settings: s,
    event: {
      type: "track",
      event: "Quote Requested",
      messageId: "m-2",
      ...at,
      properties: { value: 5 },
      context: { offline: "store", ip: "203.0.113.9", consent: { purposes: ["marketing"], signals: { gpc: true } } },
    },
    expected: {
      event_at: 1796119200000,
      action_source: "PHYSICAL_STORE",
      type: { tracking_type: "CUSTOM", custom_event_name: "Quote Requested" },
      metadata: { conversion_id: "m-2" },
      user: {
        ip_address: "d861b7e91033ebc1c1e8e7af3929010158b3241b54ca87ef73e79c32f26400ec",
        data_processing_options: { modes: ["LDU"] },
      },
    },
  },
  {
    name: "an identify has nothing to send",
    settings: s,
    event: { type: "identify", messageId: "m-3" },
    expected: null,
  },
];

export const olanva: Plugin = { destinations: [reddit], fixtures: { reddit: fixtures } };
