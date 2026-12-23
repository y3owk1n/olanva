import { adPlatforms } from "@olanva/platforms";

// Numbers and steps in a marketer's words, the same in the console, a message and an email.

export type Side = "shop" | "leads";
// made is what is left of the sales once the goods are paid for, before ads (B348).
// orders is what the workspace counts: orders, or leads (B251). qualified and won come from its CRM.
export type Totals = {
  sales: number;
  orders: number;
  visitors: number;
  buyers: number;
  qualified: number;
  won: number;
  spend: number;
  made: number;
};

// A currency by its own sign where that is only its own, such as RM. $ is many countries' and kr is
// three, so those stay told apart, as A$ or SEK.
const sign = (currency: string): "symbol" | "narrowSymbol" => {
  const own =
    new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
      .formatToParts(1)
      .find((p) => p.type === "currency")?.value ?? "";
  return /[$£¥]|^kr\.?$/i.test(own) ? "symbol" : "narrowSymbol";
};
// Money in a currency. Whole units once it is large enough that cents are noise, and never cents in
// a currency that has none.
export function money(n: number, currency: string | null): string {
  let digits = { minimumFractionDigits: 0, maximumFractionDigits: 0 };
  try {
    const own = currency
      ? (new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2)
      : 2;
    const cents = Math.abs(n) < 1000 && !Number.isInteger(n) ? own : 0;
    digits = { minimumFractionDigits: cents, maximumFractionDigits: cents };
    return new Intl.NumberFormat(
      "en",
      currency ? { style: "currency", currency, currencyDisplay: sign(currency), ...digits } : digits,
    ).format(n);
  } catch {
    // A word no one knows as a currency.
    return `${n.toLocaleString("en", { maximumFractionDigits: 2 })} ${currency}`;
  }
}
// What ads cost (B257), next to the sales whose link or click says they came by those platforms.
export type Spend = {
  total: number;
  previous: number | null;
  currency: string;
  // Costs in a currency no rate is known for, which are in no total (D39).
  left: { currency: string; amount: number }[];
  // What the platforms with costs brought: orders or leads, deals won, and their money.
  orders: number;
  won: number;
  sales: number;
  // What was left of it once the goods were paid for, or null when nobody has said. fresh is how many
  // orders were their buyer's first (B348, B349).
  made: number | null;
  fresh: number;
  // Platforms whose costs came by file and stop before these days do (B272).
  ended: { platform: string; day: string }[];
  // Campaigns that only bring the other side of a business that sells both ways, and their cost,
  // which is left out here.
  elsewhere: { campaigns: string[]; spend: number } | null;
  campaigns: {
    id: string;
    // Whether what each of its ads cost is known (B382).
    split: boolean;
    campaign: string;
    platform: string;
    channel: string;
    spend: number;
    clicks: number;
    matched: boolean;
    orders: number;
    won: number;
    sales: number;
    made: number | null;
    fresh: number;
  }[];
};
// Whose ads they are, as people say it. Any other place money went is "other" (B272).
export const PLATFORM: Record<string, string> = {
  ...Object.fromEntries(adPlatforms.map((p) => [p.id, p.name])),
  other: "Something else",
};
// What the ads gave back, in a sentence.
export function spendLine(side: Side, s: Spend): string {
  const cost = money(s.total, s.currency);
  const things = side === "leads" ? "lead" : "order";
  if (s.sales > 0 && s.total > 0)
    return [
      `You spent ${cost} on ads, and they brought ${money(s.sales, s.currency)}. That's ${money(Math.round((s.sales / s.total) * 100) / 100, s.currency)} back for every ${money(1, s.currency)}.`,
      s.made !== null &&
        s.made !== s.sales &&
        `Once the goods are paid for, you ${s.made >= s.total ? "kept" : "lost"} ${money(Math.abs(s.made - s.total), s.currency)}.`,
      side === "shop" &&
        s.fresh > 0 &&
        `${s.fresh.toLocaleString("en")} of the orders ${s.fresh === 1 ? "was a new buyer's" : "were new buyers'"}, at ${money(s.total / s.fresh, s.currency)} each.`,
    ]
      .filter(Boolean)
      .join(" ");
  if (s.orders > 0)
    return `You spent ${cost} on ads, and they brought ${s.orders.toLocaleString("en")} ${things}${s.orders === 1 ? "" : "s"}, at ${money(s.total / s.orders, s.currency)} each.`;
  return `You spent ${cost} on ads, and no ${things} has come from them yet.`;
}
export const share = (part: number, whole: number) => (whole ? part / whole : 0);
export const percent = (x: number) =>
  new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: x > 0 && x < 0.1 ? 1 : 0 }).format(x);
// A product named only by its id, such as fiddle-fig, reads as words.
export const productName = (p: { id: string; name: string | null }) =>
  p.name ??
  (/^[a-z][a-z0-9]*([-_][a-z0-9]+)*$/.test(p.id)
    ? p.id.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase())
    : p.id);

// A step in a few words, as something people did. It also reads after "never".
const DID: Record<string, string> = {
  "Product Viewed": "Looked at a product",
  "Product Added": "Added to cart",
  "Checkout Started": "Started checkout",
  "Order Completed": "Bought",
  "Lead Created": "Became a lead",
  "Lead Qualified": "Were qualified",
  "Lead Converted": "Were qualified",
  "Deal Won": "Became a customer",
  "Signed Up": "Signed up",
  "Product Removed": "Took something out of the cart",
  "Wishlist Added": "Saved a product",
  "Product Added to Wishlist": "Saved a product",
  "Order Refunded": "Got money back",
};
// The same after "haven't", for leads, who are still open and not gone.
const YET: Record<string, string> = {
  "Lead Qualified": "been qualified",
  "Lead Converted": "been qualified",
  "Deal Won": "become a customer",
  "Lead Created": "become a lead",
};
export const did = (step: string) => DID[step] ?? step;
export const didInline = (step: string) =>
  DID[step] ? DID[step].charAt(0).toLowerCase() + DID[step].slice(1) : `did ${step}`;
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
export function leakLine(
  side: Side,
  steps: readonly string[],
  at: { step: number; left: number },
  channel?: string,
): string {
  const from = at.step ? steps[at.step - 1]! : null;
  const people = `${at.left.toLocaleString("en")} ${at.left === 1 ? "person" : "people"}${channel ? ` from ${channel}` : ""}`;
  return `${people} ${from ? didInline(from) : "came"} but ${side === "leads" && from ? `${at.left === 1 ? "hasn't" : "haven't"} ${notYet(steps[at.step]!)} yet` : `never ${didInline(steps[at.step]!)}`}.`;
}

// What moved sales the most, in a sentence. Sales are visitors, times orders each, times what an
// order is worth, so the biggest of the three changes is the reason.
// The time just as long before it.
export const before = (days: number, against?: "year" | null) =>
  against === "year"
    ? days === 1
      ? "the same day last year"
      : "the same days last year"
    : days === 1
      ? "the day before"
      : `the ${days} days before`;
export function whatChanged(p: {
  kind: Side;
  days: number;
  against?: "year" | null;
  totals: Totals;
  previous: Totals | null;
}): string | undefined {
  const [now, was] = [p.totals, p.previous];
  if (!was || !now.orders || !was.orders || !now.visitors || !was.visitors) return undefined;
  const leads = p.kind === "leads";
  const things = leads ? "Leads are" : "Sales are";
  const paid = !leads && now.sales > 0 && was.sales > 0;
  const change = paid ? now.sales / was.sales - 1 : now.orders / was.orders - 1;
  if (Math.abs(change) < 0.02) return `${things} about the same as ${before(p.days, p.against)}.`;
  const up = change > 0;
  const reasons = [
    { by: Math.log(now.visitors / was.visitors), more: "more people visited", fewer: "fewer people visited" },
    {
      by: Math.log(now.orders / now.visitors / (was.orders / was.visitors)),
      more: leads ? "more visitors became leads" : "visitors bought more often",
      fewer: leads ? "fewer visitors became leads" : "visitors bought less often",
    },
    ...(paid
      ? [
          {
            by: Math.log(now.sales / now.orders / (was.sales / was.orders)),
            more: "each order was bigger",
            fewer: "each order was smaller",
          },
        ]
      : []),
  ].sort((a, b) => (up ? b.by - a.by : a.by - b.by));
  return `${things} ${up ? "up" : "down"} ${percent(Math.abs(change))} on ${before(p.days, p.against)}, mostly because ${up ? reasons[0]!.more : reasons[0]!.fewer}.`;
}

// B333: what a business wants of a month, and whether it is on its way there. The costs are the most
// it wants to pay for each, and the rest the least it wants to bring in.
export const MEASURES = ["sales", "orders", "leads", "won", "order_cost", "lead_cost"] as const;
export type Measure = (typeof MEASURES)[number];
export const isMoney = (m: Measure) => m !== "orders" && m !== "leads";
export const isCost = (m: Measure) => m === "order_cost" || m === "lead_cost";
export const sideOf = (m: Measure): Side => (m === "sales" || m === "orders" || m === "order_cost" ? "shop" : "leads");
// early: too little of the month has gone to say.
export type GoalState = "early" | "on" | "behind" | "met";
// heading is what the month ends on at this pace. A cost has none, as it doesn't add up.
export type Goal = {
  measure: Measure;
  amount: number;
  now: number | null;
  heading: number | null;
  state: GoalState;
  currency: string | null;
  daysLeft: number;
};

const WORD: Record<Measure, string> = {
  sales: "sales",
  orders: "orders",
  leads: "leads",
  won: "won revenue",
  order_cost: "ad cost for each order",
  lead_cost: "ad cost for each lead",
};
export const goalValue = (g: Goal, n: number) =>
  g.currency ? money(n, g.currency) : Math.round(n).toLocaleString("en");
// Where it stands, in a sentence.
export function goalLine(g: Goal): string {
  const [want, has] = [goalValue(g, g.amount), g.now === null ? null : goalValue(g, g.now)];
  const what = WORD[g.measure];
  if (isCost(g.measure))
    return has === null
      ? `Too few sales from ads this month to say what each costs, against your ${want}.`
      : `Each ${g.measure === "order_cost" ? "order" : "lead"} from ads cost ${has} this month, ${g.state === "behind" ? "over" : g.now! > g.amount ? "a little over" : "within"} your ${want}.`;
  if (g.state === "met") return `You reached this month's goal of ${want} in ${what}, with ${has} so far.`;
  if (g.state === "early") return `${has} of ${want} in ${what} so far this month.`;
  return `${has} of ${want} in ${what} this month. At this pace it ends at ${goalValue(g, g.heading!)}, ${g.state === "behind" ? "short of your goal" : "on track"}.`;
}
