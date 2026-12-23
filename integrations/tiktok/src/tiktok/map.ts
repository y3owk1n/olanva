import { commerce, contact, offlineOf } from "@olanva/plugin-kit/standard";
import type { RoutedEvent } from "@olanva/plugin-kit";

// Field names from TikTok's Events API 2.0 reference (prd/research.md, read 2026-12-21).
export type TikTokSettings = {
  pixelCode: string;
  accessToken: string;
  crmEventSetId?: string | undefined;
  offlineEventSetId?: string | undefined;
  offlineAccessToken?: string | undefined;
};

export type TikTokEvent = {
  event: string;
  event_time: number;
  event_id: string;
  user: Record<string, unknown>;
  page?: { url: string; referrer?: string };
  properties?: Record<string, unknown>;
  limited_data_use?: boolean;
  // A CRM's event (B211), sent apart from web events under the CRM event set.
  lead?: { lead_id?: string; lead_event_source: string };
  // A sale made off the site (B264), sent apart under the offline event set. Not part of what TikTok gets.
  offline?: true;
};

// The standard vocabulary as TikTok's standard web events (B128). Other names go as they are.
export const TIKTOK_EVENTS: Record<string, string> = {
  "Products Searched": "Search",
  "Product Viewed": "ViewContent",
  "Product Added": "AddToCart",
  "Product Added to Wishlist": "AddToWishlist",
  "Checkout Started": "InitiateCheckout",
  "Payment Info Entered": "AddPaymentInfo",
  "Order Completed": "Purchase",
  "Signed Up": "CompleteRegistration",
  "Lead Created": "Lead",
  "Trial Started": "StartTrial",
  "Subscription Started": "Subscribe",
};

// Every name TikTok knows. An offline event set takes no other.
const STANDARD = new Set([
  ...Object.values(TIKTOK_EVENTS),
  "ApplicationApproval",
  "Contact",
  "CustomizeProduct",
  "Download",
  "FindLocation",
  "Schedule",
  "SubmitApplication",
]);
const offlineName = (name: string): string | undefined => {
  // A sale a team closed is a purchase, and TikTok has no name nearer to it.
  const as = name === "Deal Won" ? "Purchase" : (TIKTOK_EVENTS[name] ?? name);
  return STANDARD.has(as) ? as : undefined;
};

// Why TikTok gets none of a sale made off the site, or nothing to send it (B264).
export function offlineSkip(e: RoutedEvent, s: TikTokSettings): string | undefined {
  const ev = e as Record<string, any>;
  if (!offlineOf(ev) || ev["context"]?.["connector"]?.["crm"]) return undefined;
  if (!s.offlineEventSetId) return "TikTok takes sales made off your site once its offline event set is added here";
  if (!offlineName(String(e.event)))
    return `TikTok takes only its own event names for these, and ${String(e.event)} isn't one`;
  const who = contact(ev);
  if (!who.email && !who.phone) return "TikTok matches these by email or phone, and this one has neither";
  // Limited Data Use is for web and app events only, so there is no way to ask for it here (B56).
  if (ev["context"]?.["consent"]?.["signals"]?.["gpc"] === true)
    return "they asked not to have their data shared, and TikTok can't limit it for these";
  return undefined;
}

// The properties a TikTok event carries, shared with the pixel.
export function tiktokProperties(props: Record<string, unknown>): Record<string, unknown> {
  const c = commerce(props);
  const products = c.products.filter((p) => p.id);
  return {
    ...(c.value !== undefined && { value: c.value }),
    ...(c.currency && { currency: c.currency }),
    ...(c.orderId && { order_id: c.orderId }),
    ...(c.query && { search_string: c.query }),
    ...(products.length && {
      content_type: "product",
      contents: products.map((p) => ({
        content_id: p.id,
        ...(p.price !== undefined && { price: p.price }),
        ...(p.quantity !== undefined && { quantity: p.quantity }),
        ...(p.name && { content_name: p.name }),
      })),
    }),
  };
}

const bare = (v: string) => v.toLowerCase().replace(/\s/g, "");

// Track events only. TikTok's server events list no page view, so pages go by the pixel alone.
export function mapTikTok(e: RoutedEvent, _s: TikTokSettings): TikTokEvent | null {
  if (e.type !== "track") return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const who = contact(ev);
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const url = (props["url"] ?? ctx["page"]?.["url"]) as string | undefined;
  const referrer = (props["referrer"] ?? ctx["page"]?.["referrer"]) as string | undefined;
  const user: Record<string, unknown> = {
    ...(who.email && { email: who.email }),
    ...(who.phone && { phone: who.phone }),
    ...(who.firstName && { first_name: who.firstName }),
    ...(who.lastName && { last_name: who.lastName }),
    ...(who.zip && { zip_code: who.zip }),
    // Told as they are, in small letters with no spaces.
    ...(who.city && { city: bare(who.city) }),
    ...(who.state && { state: bare(who.state) }),
    ...(who.country && { country: bare(who.country) }),
    // A user id only. An anonymous id may be ephemeral and is never an external id (D14).
    ...(typeof ev["userId"] === "string" && { external_id: ev["userId"] }),
    ...(ctx["clickIds"]?.["ttclid"] && { ttclid: ctx["clickIds"]["ttclid"] }),
    ...(ctx["cookies"]?.["_ttp"] && { ttp: ctx["cookies"]["_ttp"] }),
    ...(ctx["ip"] && { ip: ctx["ip"] }),
    ...(ctx["userAgent"] && { user_agent: ctx["userAgent"] }),
  };
  const properties = tiktokProperties(props);
  // B211: a CRM's event is a custom event, never a standard one, with the TikTok lead id it has.
  const app = ctx["connector"] as { title?: string; crm?: boolean } | undefined;
  if (app?.crm) {
    const lead = (ctx["externalIds"] as { type: string; id: string }[] | undefined)?.find(
      (x) => x.type === "tiktok_lead_id",
    )?.id;
    return {
      event: String(e.event),
      event_time: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
      event_id: e.messageId,
      user,
      ...(Object.keys(properties).length && { properties }),
      lead: { ...(lead && { lead_id: lead }), lead_event_source: app.title ?? "CRM" },
    };
  }
  // B264: matched by email and phone alone. TikTok lists clicks, cookies and ids as for web events only.
  if (offlineOf(ev))
    return {
      event: offlineName(String(e.event)) ?? String(e.event),
      event_time: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
      event_id: e.messageId,
      user: { ...(who.email && { email: who.email }), ...(who.phone && { phone: who.phone }) },
      ...(Object.keys(properties).length && { properties }),
      offline: true,
    };
  return {
    event: TIKTOK_EVENTS[String(e.event)] ?? String(e.event),
    event_time: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
    event_id: e.messageId,
    user,
    ...(url && { page: { url, ...(referrer && { referrer }) } }),
    ...(Object.keys(properties).length && { properties }),
    // B56: Global Privacy Control as Limited Data Use.
    ...(ctx["consent"]?.["signals"]?.["gpc"] === true && { limited_data_use: true }),
  };
}
