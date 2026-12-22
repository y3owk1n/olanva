import type { CodelessRule, Destination, Draft, Module, Rule } from "@/lib/api";
import type { KnownEvent } from "@/components/event-picker";

// What an event means, as something a person does.
const MEANS: Record<string, string> = {
  "Products Searched": "Someone searches your shop",
  "Product List Viewed": "Someone looks through a list of products",
  "Product Viewed": "Someone looks at a product",
  "Product Added": "Someone adds to their cart",
  "Product Removed": "Someone takes something out of their cart",
  "Product Added to Wishlist": "Someone saves a product for later",
  "Cart Viewed": "Someone opens their cart",
  "Checkout Started": "Someone starts to check out",
  "Payment Info Entered": "Someone enters how they'll pay",
  "Order Completed": "Someone buys",
  "Order Refunded": "Someone gets their money back",
  "Signed Up": "Someone signs up",
  "Lead Created": "Someone gets in touch",
  "Lead Qualified": "Sales says a lead is worth calling",
  "Deal Won": "A deal is signed",
  "Trial Started": "Someone starts a trial",
  "Subscription Started": "Someone starts paying",
  "Demo Booked": "Someone books a demo",
  "Pricing Viewed": "Someone looks at your prices",
};
export const means = (event: string): string | undefined => MEANS[event];

// The ones most start with, by how the workspace sells.
export const COMMON = {
  shop: ["Product Viewed", "Product Added", "Checkout Started", "Order Completed", "Signed Up", "Product Added to Wishlist"],
  leads: ["Pricing Viewed", "Demo Booked", "Lead Created", "Trial Started", "Signed Up", "Subscription Started"],
};
// Money and the CRM's own stages. A browser can miss or repeat these.
export const FROM_BACKEND = new Set(["Order Completed", "Order Refunded", "Subscription Started", "Lead Qualified", "Deal Won"]);

// Where an event is on its way: nothing catches it, its rule waits for a publish, it waits for
// its first, it is coming in, or it has stopped.
export type Stage = "missing" | "unpublished" | "waiting" | "arriving" | "quiet";
export type Tracked = { name: string; planned: boolean; stage: Stage; count: number; lastSeenAt: string | null; sources: string[]; rules: [id: string, rule: CodelessRule][] };

const QUIET = 7 * 86_400_000;
export function track(name: string, d: Draft, known: KnownEvent[], now = Date.now()): Tracked {
  const seen = known.find((e) => e.name === name);
  const rules = Object.entries(d.config.rules).filter(([, r]) => r.event === name);
  const on = rules.filter(([, r]) => r.enabled);
  const live = on.some(([id]) => !d.changes.some((c) => c.item === `rules.${id}`));
  const stage: Stage = seen?.count && seen.lastSeenAt ? (now - Date.parse(seen.lastSeenAt) > QUIET ? "quiet" : "arriving") : live ? "waiting" : on.length ? "unpublished" : "missing";
  return { name, planned: name in d.config.plan, stage, count: seen?.count ?? 0, lastSeenAt: seen?.lastSeenAt ?? null, sources: seen?.sources ?? [], rules };
}

// What a tool gets an event as (B258), or undefined when it is not sent. refused is a tool with a
// closed list of names that this one isn't on.
export function arrival(d: Destination, module: Module, event: string): { as?: string; own: boolean; some: boolean; refused: boolean } {
  const rule: Rule | undefined = d.events ? (d.events[event] ?? d.events["*"]) : {};
  const name = rule?.as ?? event;
  const own = module.arrivesAs?.[name] ?? (module.names?.includes(name) ? name : undefined);
  const as = rule && (own ?? (module.names ? undefined : name));
  return { ...(as && { as }), own: !!own, some: !!rule?.when, refused: !!rule && !as };
}

// A rule's id, made for the person so they never have to.
export function ruleId(from: string, taken: string[]): string {
  const base = from.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 50) || "rule";
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
// Read back as words, such as add-to-cart: Add to cart.
export const ruleName = (id: string) => id.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());
