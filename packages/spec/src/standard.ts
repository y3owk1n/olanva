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
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : undefined);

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
  const products = list.map((p) => (p && typeof p === "object" ? product(p) : undefined)).filter((p): p is Product => p !== undefined);
  const single = products.length === 1 && !Array.isArray(props["products"]) ? products[0]! : undefined;
  const value = num(props["value"]) ?? num(props["revenue"]) ?? num(props["total"]) ?? (single?.price !== undefined ? single.price * (single.quantity ?? 1) : undefined);
  const currency = str(props["currency"])?.toUpperCase();
  const orderId = str(props["order_id"]);
  const query = str(props["query"]);
  return { products, ...(value !== undefined && { value }), ...(currency && { currency }), ...(orderId && { orderId }), ...(query && { query }) };
}

// Where a person's email and phone are on an event until profiles exist (D14).
export function contact(e: Record<string, any>): { email?: string; phone?: string; firstName?: string; lastName?: string } {
  const from = (k: string): string | undefined => str(e["traits"]?.[k]) ?? str(e["context"]?.["traits"]?.[k]) ?? str(e["properties"]?.[k]);
  const out: { email?: string; phone?: string; firstName?: string; lastName?: string } = {};
  const email = from("email");
  const phone = from("phone");
  const firstName = from("firstName") ?? from("first_name");
  const lastName = from("lastName") ?? from("last_name");
  if (email) out.email = email;
  if (phone) out.phone = phone;
  if (firstName) out.firstName = firstName;
  if (lastName) out.lastName = lastName;
  return out;
}

// Where a sale made off the site happened, as context.offline says (B264).
export type Offline = "store" | "phone" | "other";
export function offlineOf(body: Record<string, unknown>): Offline | undefined {
  const v = (body["context"] as { offline?: unknown } | undefined)?.offline;
  return v === "store" || v === "phone" || v === "other" ? v : undefined;
}
