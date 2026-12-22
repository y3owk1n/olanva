import { commerce, contact } from "@fluxwren/plugin-kit/standard";
import type { RoutedEvent } from "@fluxwren/plugin-kit";

// Field names from TikTok's Events API 2.0 reference (prd/research.md, read 2026-12-21).
export type TikTokSettings = { pixelCode: string; accessToken: string; crmEventSetId?: string | undefined };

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
    const lead = (ctx["externalIds"] as { type: string; id: string }[] | undefined)?.find((x) => x.type === "tiktok_lead_id")?.id;
    return {
      event: String(e.event),
      event_time: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
      event_id: e.messageId,
      user,
      ...(Object.keys(properties).length && { properties }),
      lead: { ...(lead && { lead_id: lead }), lead_event_source: app.title ?? "CRM" },
    };
  }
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
