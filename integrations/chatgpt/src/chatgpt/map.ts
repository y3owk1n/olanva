import { commerce, contact, offlineOf } from "@olanva/plugin-kit/standard";
import type { RoutedEvent } from "@olanva/plugin-kit";

// Field names from OpenAI's Conversions API pages (developers.openai.com/ads, read 2026-12-23).
export type ChatGptSettings = { pixelId: string; apiKey: string };
export type ChatGptEvent = {
  id: string;
  type: string;
  timestamp_ms: number;
  custom_event_name?: string;
  oppref?: string;
  source_url?: string;
  action_source: "web" | "physical_store" | "phone_call" | "offline" | "other";
  opt_out?: true;
  user?: Record<string, unknown>;
  data: Record<string, unknown>;
};

// The standard vocabulary as OpenAI's event types (B353). Others go as custom events.
export const CHATGPT_EVENTS: Record<string, string> = {
  "Product List Viewed": "contents_viewed",
  "Product Viewed": "contents_viewed",
  "Product Added": "items_added",
  "Checkout Started": "checkout_started",
  "Order Completed": "order_created",
  "Signed Up": "registration_completed",
  "Lead Created": "lead_created",
  "Appointment Booked": "appointment_scheduled",
  "Demo Booked": "appointment_scheduled",
  "Trial Started": "trial_started",
  "Subscription Started": "subscription_created",
};
// What each type's data is called.
export const CHATGPT_TYPES: Record<string, "contents" | "customer_action" | "plan_enrollment"> = {
  page_viewed: "contents",
  contents_viewed: "contents",
  items_added: "contents",
  checkout_started: "contents",
  order_created: "contents",
  appointment_scheduled: "customer_action",
  lead_created: "customer_action",
  registration_completed: "customer_action",
  subscription_created: "plan_enrollment",
  trial_started: "plan_enrollment",
};

const customName = (event: string) =>
  event
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+/, "")
    .slice(0, 64)
    .replace(/_+$/, "");

// 25.99 dollars is 2599, and 1200 yen is 1200.
function minor(amount: number, currency: string): number {
  let digits = 2;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    // not a currency, which validate says
  }
  return Math.round(amount * 10 ** digits);
}

// The type and data of an event, shared with the pixel.
export function chatgptData(e: RoutedEvent): { type: string; custom?: string; data: Record<string, unknown> } | null {
  const own = String(e.event);
  // A name that comes out as one of OpenAI's is that one, as a custom event may not have it.
  const type =
    e.type === "page"
      ? "page_viewed"
      : e.type === "track"
        ? (CHATGPT_EVENTS[own] ?? (Object.hasOwn(CHATGPT_TYPES, customName(own)) ? customName(own) : "custom"))
        : undefined;
  if (!type) return null;
  const custom = type === "custom" ? customName(own) : undefined;
  if (custom === "") return null;
  const c = commerce((e["properties"] ?? {}) as Record<string, unknown>);
  // An amount says nothing without its currency.
  const money = (n: number | undefined) =>
    n !== undefined && c.currency ? { amount: minor(n, c.currency), currency: c.currency } : {};
  const kind = CHATGPT_TYPES[type] ?? "custom";
  const contents = kind === "customer_action" || e.type === "page" ? [] : c.products.filter((p) => p.id);
  return {
    type,
    ...(custom && { custom }),
    data: {
      type: kind,
      ...money(c.value),
      ...(contents.length && {
        contents: contents.map((p) => ({
          id: p.id,
          ...(p.name && { name: p.name }),
          content_type: "product",
          ...(p.quantity !== undefined && { quantity: Math.max(1, Math.round(p.quantity)) }),
          ...money(p.price),
        })),
      }),
    },
  };
}

export function mapChatGpt(e: RoutedEvent): ChatGptEvent | null {
  const what = chatgptData(e);
  if (!what) return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const who = contact(ev);
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const url = (props["url"] ?? ctx["page"]?.["url"]) as string | undefined;
  const offline = offlineOf(ev);
  const crm = ctx["connector"]?.["crm"] === true;
  // OpenAI takes a click of the last 30 days.
  const seen = ctx["clickSeen"]?.["oppref"];
  const old = typeof seen === "number" && (Number.isNaN(at) ? Date.now() : at) - seen > 30 * 86_400_000;
  const click = ((!old && ctx["clickIds"]?.["oppref"]) || ctx["cookies"]?.["__oppref"]) as string | undefined;
  const user: Record<string, unknown> = {
    ...(who.email && { emails_sha256: [who.email] }),
    ...(who.phone && { phone_numbers_sha256: [who.phone] }),
    ...(who.firstName && { first_names_sha256: [who.firstName] }),
    ...(who.lastName && { last_names_sha256: [who.lastName] }),
    ...(who.city && { cities: [who.city.toLowerCase()] }),
    ...(who.state && { regions: [who.state.toLowerCase()] }),
    ...(who.zip && { postal_codes: [who.zip.toLowerCase()] }),
    ...(who.country && { countries: [who.country.toUpperCase()] }),
    // A user id only. An anonymous id may be ephemeral and is never an external id (D14).
    ...(typeof ev["userId"] === "string" && { external_ids_sha256: [ev["userId"]] }),
    // Only the pixel's own cookie, never one made up here.
    ...(ctx["cookies"]?.["__obref"] && { obref: ctx["cookies"]["__obref"] }),
    ...(ctx["ip"] && { ip_address: ctx["ip"] }),
    ...(ctx["userAgent"] && { user_agent: ctx["userAgent"] }),
  };
  const web = !!url && !offline && !crm;
  return {
    id: e.messageId,
    type: what.type,
    timestamp_ms: Number.isNaN(at) ? Date.now() : at,
    ...(what.custom && { custom_event_name: what.custom }),
    ...(click && { oppref: click }),
    ...(web && { source_url: url }),
    action_source: offline
      ? ({ store: "physical_store", phone: "phone_call", other: "offline" } as const)[offline]
      : web
        ? "web"
        : "other",
    // B56: Global Privacy Control as an opt out of personalised ads.
    ...(ctx["consent"]?.["signals"]?.["gpc"] === true && { opt_out: true as const }),
    ...(Object.keys(user).length && { user }),
    data: what.data,
  };
}
