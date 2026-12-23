// The standard event vocabulary (D18), from Segment's e-commerce and B2B specs. Each ad
// module maps these to its vendor's own standard events.
export const STANDARD_EVENTS = [
  "Products Searched",
  "Product List Viewed",
  "Product Viewed",
  "Product Added",
  "Product Removed",
  "Product Added to Wishlist",
  "Cart Viewed",
  "Checkout Started",
  "Payment Info Entered",
  "Order Completed",
  "Order Refunded",
  "Signed Up",
  "Lead Created",
  "Trial Started",
  "Subscription Started",
] as const;
export type StandardEvent = (typeof STANDARD_EVENTS)[number];

export type Product = { id: string; name?: string; price?: number; quantity?: number; category?: string };
export type Commerce = { value?: number; currency?: string; orderId?: string; query?: string; products: Product[] };

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : undefined;

function product(p: Record<string, unknown>): Product | undefined {
  const id = str(p["product_id"]) ?? str(p["sku"]) ?? str(p["id"]);
  if (!id) return undefined;
  const out: Product = { id };
  const name = str(p["name"]);
  const price = num(p["price"]);
  const quantity = num(p["quantity"]);
  const category = str(p["category"]);
  if (name) out.name = name;
  if (price !== undefined) out.price = price;
  if (quantity !== undefined) out.quantity = quantity;
  if (category) out.category = category;
  return out;
}

// The commerce fields of a standard event's properties: products[] or a single product, the
// value (value, then revenue, then total, then price times quantity), currency and order id.
export function commerce(props: Record<string, unknown> = {}): Commerce {
  const list = Array.isArray(props["products"]) ? (props["products"] as Record<string, unknown>[]) : [props];
  const products = list
    .map((p) => (p && typeof p === "object" ? product(p) : undefined))
    .filter((p): p is Product => p !== undefined);
  const single = products.length === 1 && !Array.isArray(props["products"]) ? products[0]! : undefined;
  const value =
    num(props["value"]) ??
    num(props["revenue"]) ??
    num(props["total"]) ??
    (single?.price !== undefined ? single.price * (single.quantity ?? 1) : undefined);
  const currency = str(props["currency"])?.toUpperCase();
  const orderId = str(props["order_id"]);
  const query = str(props["query"]);
  return {
    products,
    ...(value !== undefined && { value }),
    ...(currency && { currency }),
    ...(orderId && { orderId }),
    ...(query && { query }),
  };
}

// What an event says of the person: its own traits, then its context's, then its properties. The address is
// a traits.address, as Segment has it.
export type Contact = {
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
};
export function contact(e: Record<string, any>): Contact {
  const from = (...keys: string[]) =>
    keys
      .map((k) => str(e["traits"]?.[k]) ?? str(e["context"]?.["traits"]?.[k]) ?? str(e["properties"]?.[k]))
      .find(Boolean);
  const home = (e["traits"]?.["address"] ?? e["context"]?.["traits"]?.["address"]) as
    | Record<string, unknown>
    | undefined;
  const at = (...keys: string[]) =>
    home && typeof home === "object" ? keys.map((k) => str(home[k])).find(Boolean) : undefined;
  const country = at("country");
  const state = at("state");
  const found = {
    email: from("email"),
    phone: from("phone"),
    firstName: from("firstName", "first_name"),
    lastName: from("lastName", "last_name"),
    city: at("city"),
    // In the US every vendor wants the two letters.
    state: state && (state.length === 2 || (country && !/^us/i.test(country))) ? state : undefined,
    zip: at("postalCode", "postal_code", "zip"),
    // By its two letters. A name in words is no use to them.
    country: country?.length === 2 ? country : undefined,
  };
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v)) as Contact;
}

// Where a sale made off the site happened, as context.offline says (B264).
export type Offline = "store" | "phone" | "other";
export function offlineOf(body: Record<string, unknown>): Offline | undefined {
  const v = (body["context"] as { offline?: unknown } | undefined)?.offline;
  return v === "store" || v === "phone" || v === "other" ? v : undefined;
}

// How the visit an event is part of came, as analytics tools read it: its campaign's own tags, the site
// before it and the session it is in.
export type VisitOf = {
  utm: Record<string, string>;
  host?: string;
  referrer?: string;
  referringDomain?: string;
  session?: { id: string; startedAt: number };
};
export function visitOf(e: Record<string, any>): VisitOf {
  const ctx = (e["context"] ?? {}) as Record<string, any>;
  const utm: Record<string, string> = {};
  for (const [k, v] of Object.entries((ctx["campaign"] ?? {}) as Record<string, unknown>))
    if (str(v) && /^(name|source|medium|term|content)$/.test(k))
      utm[k === "name" ? "utm_campaign" : `utm_${k}`] = str(v)!;
  const host = (v: unknown) => (typeof v === "string" && URL.canParse(v) ? new URL(v).host : undefined);
  const referrer = str(ctx["page"]?.["referrer"]);
  const started = Date.parse(String(ctx["session"]?.["startedAt"] ?? ""));
  const found = {
    host: host(ctx["page"]?.["url"]),
    referrer,
    referringDomain: host(referrer),
    session:
      str(ctx["session"]?.["id"]) && !Number.isNaN(started)
        ? { id: ctx["session"]["id"] as string, startedAt: started }
        : undefined,
  };
  return { utm, ...(Object.fromEntries(Object.entries(found).filter(([, v]) => v)) as Omit<VisitOf, "utm">) };
}
