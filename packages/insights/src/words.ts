// Numbers and steps in a marketer's words, the same in the console, a message and an email.

export type Side = "shop" | "leads";
// orders is what the workspace counts: orders, or leads (B251). qualified and won come from its CRM.
export type Totals = { sales: number; orders: number; visitors: number; buyers: number; qualified: number; won: number };

// Money in the shop's currency. Whole units once it is large enough that cents are noise.
export function money(n: number, currency: string | null): string {
  const cents = Math.abs(n) < 1000 && !Number.isInteger(n) ? 2 : 0;
  const digits = { minimumFractionDigits: cents, maximumFractionDigits: cents };
  try {
    return new Intl.NumberFormat("en", currency ? { style: "currency", currency, ...digits } : digits).format(n);
  } catch {
    return `${n.toLocaleString("en", digits)} ${currency}`;
  }
}
export const share = (part: number, whole: number) => (whole ? part / whole : 0);
export const percent = (x: number) => new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: x > 0 && x < 0.1 ? 1 : 0 }).format(x);
// A product named only by its id, such as fiddle-fig, reads as words.
export const productName = (p: { id: string; name: string | null }) => p.name ?? (/^[a-z][a-z0-9]*([-_][a-z0-9]+)*$/.test(p.id) ? p.id.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase()) : p.id);

// A step in a few words, as something people did. It also reads after "never".
const DID: Record<string, string> = {
  "Product Viewed": "Looked at a product",
  "Product Added": "Added to cart",
  "Checkout Started": "Started checkout",
  "Order Completed": "Bought",
  "Lead Created": "Became a lead",
  "Lead Qualified": "Were qualified",
  "Lead Converted": "Were qualified",
  "Deal Won": "Signed a deal",
  "Signed Up": "Signed up",
};
// The same after "haven't", for leads, who are still open and not gone.
const YET: Record<string, string> = { "Lead Qualified": "been qualified", "Lead Converted": "been qualified", "Deal Won": "signed a deal", "Lead Created": "become a lead" };
export const did = (step: string) => DID[step] ?? step;
export const didInline = (step: string) => (DID[step] ? DID[step].charAt(0).toLowerCase() + DID[step].slice(1) : `did ${step}`);
export const notYet = (step: string) => YET[step] ?? didInline(step);

// The step most people stop at, and how many. Most visitors never become leads, which is no
// news, so for leads it is what stalls after that. Nor is it news that some who came to the site
// of a business that sells both ways came for its other side.
export function leak(side: Side, reached: readonly number[], both = false): { step: number; left: number } | undefined {
  const lost = reached.slice(1).map((n, i) => reached[i]! - n);
  const from = (side === "leads" || both) && lost.length > 1 ? 1 : 0;
  const left = Math.max(0, ...lost.slice(from));
  return left ? { step: lost.indexOf(left, from), left } : undefined;
}
// That step in a sentence. step is the one they didn't take.
export function leakLine(side: Side, steps: readonly string[], at: { step: number; left: number }, channel?: string): string {
  const from = at.step ? steps[at.step - 1]! : null;
  const people = `${at.left.toLocaleString("en")} ${at.left === 1 ? "person" : "people"}${channel ? ` from ${channel}` : ""}`;
  return `${people} ${from ? didInline(from) : "came"} but ${side === "leads" && from ? `haven't ${notYet(steps[at.step]!)} yet` : `never ${didInline(steps[at.step]!)}`}.`;
}

// What moved sales the most, in a sentence. Sales are visitors, times orders each, times what an
// order is worth, so the biggest of the three changes is the reason.
export function whatChanged(p: { kind: Side; days: number; totals: Totals; previous: Totals | null }): string | undefined {
  const [now, was] = [p.totals, p.previous];
  if (!was || !now.orders || !was.orders || !now.visitors || !was.visitors) return undefined;
  const leads = p.kind === "leads";
  const things = leads ? "Leads are" : "Sales are";
  const paid = !leads && now.sales > 0 && was.sales > 0;
  const change = paid ? now.sales / was.sales - 1 : now.orders / was.orders - 1;
  if (Math.abs(change) < 0.02) return `${things} about the same as the ${p.days} days before.`;
  const up = change > 0;
  const reasons = [
    { by: Math.log(now.visitors / was.visitors), more: "more people visited", fewer: "fewer people visited" },
    { by: Math.log(now.orders / now.visitors / (was.orders / was.visitors)), more: leads ? "more visitors became leads" : "visitors bought more often", fewer: leads ? "fewer visitors became leads" : "visitors bought less often" },
    ...(paid ? [{ by: Math.log(now.sales / now.orders / (was.sales / was.orders)), more: "each order was bigger", fewer: "each order was smaller" }] : []),
  ].sort((a, b) => (up ? b.by - a.by : a.by - b.by));
  return `${things} ${up ? "up" : "down"} ${percent(Math.abs(change))} on the ${p.days} days before, mostly because ${up ? reasons[0]!.more : reasons[0]!.fewer}.`;
}
