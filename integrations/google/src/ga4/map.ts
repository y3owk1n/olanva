import { commerce, contact } from "@olanva/plugin-kit/standard";
import type { RoutedEvent } from "@olanva/plugin-kit";

// Field names from the GA4 Measurement Protocol reference (prd/research.md, read 2026-12-21).
export type Ga4Settings = { measurementId: string; apiSecret: string; region: "global" | "eu" };

export type Ga4Event = { name: string; params: Record<string, unknown> };
export type Ga4Request = {
  client_id: string;
  user_id?: string;
  timestamp_micros: number;
  consent?: { ad_user_data: "GRANTED" | "DENIED"; ad_personalization: "GRANTED" | "DENIED" };
  user_data?: { sha256_email_address?: string; sha256_phone_number?: string };
  events: [Ga4Event];
};

// The standard vocabulary as GA4's recommended events (B128).
export const GA4_EVENTS: Record<string, string> = {
  "Products Searched": "search",
  "Product List Viewed": "view_item_list",
  "Product Viewed": "view_item",
  "Product Added": "add_to_cart",
  "Product Removed": "remove_from_cart",
  "Product Added to Wishlist": "add_to_wishlist",
  "Cart Viewed": "view_cart",
  "Checkout Started": "begin_checkout",
  "Payment Info Entered": "add_payment_info",
  "Order Completed": "purchase",
  "Order Refunded": "refund",
  "Signed Up": "sign_up",
  "Lead Created": "generate_lead",
};

// Other names in GA4's form: letters, digits and underscores, starting with a letter.
const ga4Name = (name: string) =>
  name
    .trim()
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^[^A-Za-z]+|_+$/g, "")
    .toLowerCase()
    .slice(0, 40);

// The GA4 event for a Olanva event, shared by the page and the server.
export function ga4Event(e: RoutedEvent): Ga4Event | null {
  const ev = e as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const page = (ev["context"]?.["page"] ?? {}) as Record<string, unknown>;
  if (e.type === "page") {
    const params: Record<string, unknown> = {};
    const location = props["url"] ?? page["url"];
    const referrer = props["referrer"] ?? page["referrer"];
    const title = props["title"] ?? page["title"];
    if (location) params["page_location"] = location;
    if (referrer) params["page_referrer"] = referrer;
    if (title) params["page_title"] = title;
    return { name: "page_view", params };
  }
  if (e.type !== "track") return null;
  const c = commerce(props);
  const items = c.products.map((p) => ({
    item_id: p.id,
    ...(p.name && { item_name: p.name }),
    ...(p.price !== undefined && { price: p.price }),
    ...(p.quantity !== undefined && { quantity: p.quantity }),
    ...(p.category && { item_category: p.category }),
  }));
  const params: Record<string, unknown> = {
    ...rest(props),
    ...(c.currency && { currency: c.currency }),
    ...(c.value !== undefined && { value: c.value }),
    ...(c.orderId && { transaction_id: c.orderId }),
    ...(c.query && { search_term: c.query }),
    ...(items.length && { items }),
  };
  return { name: GA4_EVENTS[String(e.event)] ?? ga4Name(String(e.event)), params };
}

// The event's other details, as GA4 names parameters. Never who the person is, which Google forbids, nor
// what the fields above say already.
const SAID =
  /^(products?|items?|value|revenue|total|price|quantity|currency|order_?id|product_?id|sku|query|url|referrer|title)$|e_?mail|phone|mobile|(first|last|full|user)_?name|^name$|address|birth|passw/i;
function rest(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    const key = ga4Name(k);
    if (SAID.test(k) || !key || /^(ga_|google_|firebase_|gtag)/.test(key) || Object.keys(out).length === 18) continue;
    if (typeof v === "number" || typeof v === "boolean") out[key] = v;
    else if (typeof v === "string" && v && !v.includes("@")) out[key] = v.slice(0, 100);
  }
  return out;
}

const cookieOf = (ev: Record<string, any>, name: string): string | undefined => {
  const v = ev["context"]?.["cookies"]?.[name];
  return typeof v === "string" && v ? v : undefined;
};
// The session cookie is _ga_ and the measurement id without its G- prefix.
export const sessionCookie = (s: Ga4Settings) => `_ga_${s.measurementId.replace(/^G-/, "")}`;

// B43: only with the page's own GA cookies. The module never makes up a client or session id (D17).
export const hasGaCookies = (e: RoutedEvent) => cookieOf(e as Record<string, any>, "_ga") !== undefined;

// Since 2026-02-17 the Measurement Protocol takes the whole _ga and session cookie values.
export function mapGa4(e: RoutedEvent, s: Ga4Settings): Ga4Request | null {
  const ev = e as Record<string, any>;
  const clientId = cookieOf(ev, "_ga");
  const event = ga4Event(e);
  if (!clientId || !event) return null;
  const session = cookieOf(ev, sessionCookie(s));
  if (session) event.params["session_id"] = session;
  // Without it Google leaves the event out of engaged sessions and who is there now.
  event.params["engagement_time_msec"] = 1;
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const who = contact(ev);
  const purposes = ev["context"]?.["consent"]?.["purposes"] as string[] | undefined;
  // B56: the event's consent as Google consent mode fields.
  const ads = purposes ? (purposes.includes("marketing") ? "GRANTED" : "DENIED") : undefined;
  return {
    client_id: clientId,
    ...(typeof ev["userId"] === "string" && { user_id: ev["userId"] }),
    timestamp_micros: (Number.isNaN(at) ? Date.now() : at) * 1000,
    ...(ads && { consent: { ad_user_data: ads, ad_personalization: ads } }),
    ...((who.email || who.phone) && {
      user_data: {
        ...(who.email && { sha256_email_address: who.email }),
        ...(who.phone && { sha256_phone_number: who.phone }),
      },
    }),
    events: [event],
  };
}
