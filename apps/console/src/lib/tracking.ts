import type { CodelessRule, Destination, Draft, Module, Rule } from "@/lib/api";
import { CALLS } from "@/lib/format";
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
  "Deal Won": "A lead becomes a customer",
  "Appointment Booked": "Someone books an appointment",
  "Quote Requested": "Someone asks for a quote",
  "Brochure Downloaded": "Someone downloads your brochure",
  "Trial Started": "Someone starts a trial",
  "Subscription Started": "Someone starts paying",
  "Demo Booked": "Someone books a demo",
  "Pricing Viewed": "Someone looks at your prices",
  "Heard About Us": "Someone says how they heard about you",
  "WhatsApp Opened": "Someone opens a WhatsApp chat with you",
};
export const means = (event: string): string | undefined => MEANS[event];

// The ones most start with, by how the workspace sells.
export const COMMON = {
  shop: [
    "Product Viewed",
    "Product Added",
    "Checkout Started",
    "Order Completed",
    "Signed Up",
    "Product Added to Wishlist",
  ],
  // Leads who buy for themselves, and those who buy for where they work.
  people: [
    "Lead Created",
    "Appointment Booked",
    "Quote Requested",
    "Brochure Downloaded",
    "Pricing Viewed",
    "Signed Up",
  ],
  companies: ["Lead Created", "Demo Booked", "Pricing Viewed", "Trial Started", "Signed Up", "Subscription Started"],
};
// Money and the CRM's own stages. A browser can miss or repeat these.
export const FROM_BACKEND = new Set([
  "Order Completed",
  "Order Refunded",
  "Subscription Started",
  "Lead Qualified",
  "Deal Won",
]);

// Where an event is on its way: nothing catches it, its rule waits for a publish, it waits for
// its first, it is coming in, or it has stopped.
export type Stage = "missing" | "unpublished" | "waiting" | "arriving" | "quiet";
export type Tracked = {
  name: string;
  planned: boolean;
  stage: Stage;
  count: number;
  lastSeenAt: string | null;
  sources: string[];
  rules: [id: string, rule: CodelessRule][];
};

const QUIET = 7 * 86_400_000;
export function track(name: string, d: Draft, known: KnownEvent[], now = Date.now()): Tracked {
  const seen = known.find((e) => e.name === name);
  const rules = Object.entries(d.config.rules).filter(([, r]) => r.event === name);
  const on = rules.filter(([, r]) => r.enabled);
  const live = on.some(([id]) => !d.changes.some((c) => c.item === `rules.${id}`));
  const stage: Stage =
    seen?.count && seen.lastSeenAt
      ? now - Date.parse(seen.lastSeenAt) > QUIET
        ? "quiet"
        : "arriving"
      : live
        ? "waiting"
        : on.length
          ? "unpublished"
          : "missing";
  return {
    name,
    planned: name in d.config.plan,
    stage,
    count: seen?.count ?? 0,
    lastSeenAt: seen?.lastSeenAt ?? null,
    sources: seen?.sources ?? [],
    rules,
  };
}

// A tool's event rules as the router reads them. One that counts each event as a conversion takes only
// the ones named, and its purchase when none are (B268).
export function listed(d: Destination, module: Module): Record<string, Rule> {
  const events = d.events ?? { "*": {} };
  if (!module.onlyNamed) return events;
  const named = Object.entries(events).filter(([k]) => k !== "*");
  return named.length || !("*" in events) ? Object.fromEntries(named) : { [module.onlyNamed]: events["*"] ?? {} };
}
// What a tool gets an event as (B258), judged as the router does. why is what keeps it from going:
// switched off, not one picked for a tool that takes only picked ones, a name the tool doesn't
// know, or a tool that takes no events at all.
export type Arrival = {
  as?: string;
  own: boolean;
  some: boolean;
  batch: boolean;
  why?: "off" | "unpicked" | "unknown" | "audiences";
};
export function arrival(d: Destination, module: Module, event: string): Arrival {
  const none = { own: false, some: false, batch: false };
  if (module.category === "warehouse") return { ...none, as: event, batch: true };
  if (module.audience && !module.events) return { ...none, why: "audiences" };
  const rules = module.events ? (d.events ?? {}) : listed(d, module);
  const rule: Rule | undefined = rules[event] ?? rules["*"];
  if (!rule) return { ...none, why: "unpicked" };
  if (rule.off) return { ...none, why: "off" };
  const name = rule.as ?? event;
  const own = module.arrivesAs?.[name] ?? (module.names?.includes(name) ? name : undefined);
  // Page views and the like go by their own calls, which every tool knows.
  if (!own && module.names && !(event in CALLS)) return { ...none, why: "unknown" };
  return { as: own ?? name, own: !!own, some: !!rule.when, batch: false };
}

// Switches one event on or off for one tool, leaving the rest of what it gets alone (B262).
export function send(d: Destination, module: Module, event: string, on: boolean): void {
  if (module.onlyNamed) d.events = listed(d, module);
  if (on) {
    const { off: _, ...rule } = d.events?.[event] ?? {};
    d.events ??= {};
    if ("*" in d.events && !Object.keys(rule).length) delete d.events[event];
    else d.events[event] = rule;
    return;
  }
  // No list means every event, except for a tool that takes only picked ones.
  if (!module.events) d.events ??= { "*": {} };
  if (d.events && "*" in d.events) d.events[event] = { ...d.events[event], off: true };
  else delete d.events?.[event];
  if (module.events && d.events && !Object.keys(d.events).length) delete d.events;
}

// A rule's id, made for the person so they never have to.
export function ruleId(from: string, taken: string[]): string {
  const base =
    from
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^[^a-z]+|-+$/g, "")
      .slice(0, 50) || "rule";
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
// Read back as words, such as add-to-cart: Add to cart.
export const ruleName = (id: string) => id.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());
