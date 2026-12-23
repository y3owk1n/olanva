import { commerce, contact, offlineOf } from "@olanva/plugin-kit/standard";
import type { RoutedEvent } from "@olanva/plugin-kit";

// Field names from Meta's Conversions API parameter pages (prd/research.md, read 2026-12-21).
export type MetaSettings = { pixelId: string; accessToken: string };

export type MetaEvent = {
  event_name: string;
  event_time: number;
  event_id: string;
  action_source: "website" | "system_generated" | "physical_store" | "phone_call" | "other";
  event_source_url?: string;
  user_data: Record<string, unknown>;
  custom_data?: Record<string, unknown>;
  data_processing_options?: string[];
  data_processing_options_country?: number;
  data_processing_options_state?: number;
};

// The standard vocabulary as Meta's standard events (B128). Other names go as custom events.
export const META_EVENTS: Record<string, string> = {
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

export const META_STANDARD = new Set([
  ...Object.values(META_EVENTS),
  "PageView",
  "Contact",
  "CustomizeProduct",
  "Donate",
  "FindLocation",
  "Schedule",
  "SubmitApplication",
]);

// fbc as the pixel would have made it from the landing page's fbclid (B47).
export function fbcOf(ctx: Record<string, any>): string | undefined {
  const cookie = typeof ctx["cookies"]?.["_fbc"] === "string" ? (ctx["cookies"]["_fbc"] as string) : "";
  const fbclid = ctx["clickIds"]?.["fbclid"];
  const seen = ctx["clickSeen"]?.["fbclid"];
  const [, , when, ...click] = cookie.split(".");
  // The cookie can be of an ad clicked before this one, where the pixel hasn't run since.
  if (cookie && !(typeof seen === "number" && click.join(".") !== fbclid && seen > Number(when))) return cookie;
  return typeof fbclid === "string" && typeof seen === "number" ? `fb.1.${seen}.${fbclid}` : cookie || undefined;
}

export function mapMeta(e: RoutedEvent, _s: MetaSettings): MetaEvent | null {
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  let name: string;
  if (e.type === "page") name = "PageView";
  else if (e.type === "track") name = META_EVENTS[String(e.event)] ?? String(e.event);
  else return null;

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
    // Only the pixel's own cookie. Never one made up here (B47).
    ...(ctx["cookies"]?.["_fbp"] && { fbp: ctx["cookies"]["_fbp"] }),
  };
  const fbc = fbcOf(ctx);
  if (fbc) user_data["fbc"] = fbc;
  // B186: a CRM's own event, with the Lead Ads lead id when the record has one. The id is digits
  // kept as text here, as it can be longer than a number holds, and sent as a number.
  const app = ctx["connector"] as { title?: string; crm?: boolean } | undefined;
  const crm = app?.crm === true;
  const lead = (ctx["externalIds"] as { type: string; id: string }[] | undefined)?.find(
    (x) => x.type === "meta_lead_id",
  )?.id;
  if (crm && lead && /^\d{1,20}$/.test(lead)) user_data["lead_id"] = lead;

  const offline = offlineOf(ev);
  // Meta takes no website event without its page and the browser that was on it.
  const web = !!url && !!ctx["userAgent"] && !crm && !offline;
  const c = commerce(props);
  const products = c.products.filter((p) => p.id);
  const custom_data: Record<string, unknown> = {
    ...(crm && { event_source: "crm", lead_event_source: app!.title ?? "CRM" }),
    ...(c.value !== undefined && { value: c.value }),
    ...(c.currency && { currency: c.currency }),
    ...(c.orderId && { order_id: c.orderId }),
    ...(c.query && { search_string: c.query }),
    ...(products.length && {
      content_type: "product",
      content_ids: products.map((p) => p.id),
      contents: products.map((p) => ({
        id: p.id,
        quantity: p.quantity ?? 1,
        ...(p.price !== undefined && { item_price: p.price }),
      })),
      num_items: products.reduce((n, p) => n + (p.quantity ?? 1), 0),
    }),
  };
  // B56: Global Privacy Control as Limited Data Use, with Meta finding the state.
  const ldu = ctx["consent"]?.["signals"]?.["gpc"] === true;
  return {
    event_name: name,
    event_time: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
    event_id: e.messageId,
    action_source: offline
      ? { store: "physical_store" as const, phone: "phone_call" as const, other: "other" as const }[offline]
      : crm
        ? "system_generated"
        : web
          ? "website"
          : "other",
    ...(web && { event_source_url: url }),
    user_data,
    ...(Object.keys(custom_data).length && { custom_data }),
    ...(ldu && {
      data_processing_options: ["LDU"],
      data_processing_options_country: 0,
      data_processing_options_state: 0,
    }),
  };
}
