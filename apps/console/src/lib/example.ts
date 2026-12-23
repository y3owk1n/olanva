import type { Journeys, Performance, Side, Totals } from "@/lib/insights";

// B277: made-up numbers for a workspace nothing has come into yet, so its people see what they are
// setting up. The parts add up to the whole, as real ones do.
const WEEK = [1.2, 0.8, 0.85, 0.9, 1, 1.2, 1.35];
const DAYS = 30;

function day(back: number, side: Side, scale: number): { day: string } & Totals {
  const at = new Date(Date.now() - back * 86_400_000);
  const pace = WEEK[at.getDay()]! * scale * (1 + ((back * 7) % 5) / 25);
  const visitors = Math.round(120 * pace);
  const orders = Math.round(visitors * (side === "leads" ? 0.05 : 0.09));
  const won = side === "leads" ? Math.round(orders / 5) : 0;
  return {
    day: at.toLocaleDateString("en-CA"),
    visitors,
    orders,
    buyers: orders,
    qualified: side === "leads" ? Math.round(orders / 2) : 0,
    won,
    sales: side === "leads" ? won * 1_600 : orders * 58,
    spend: Math.round((side === "leads" ? 240 : 95) * pace),
    made: 0,
  };
}
const add = (days: Totals[]): Totals =>
  days.reduce(
    (a, d) => ({
      sales: a.sales + d.sales,
      orders: a.orders + d.orders,
      visitors: a.visitors + d.visitors,
      made: 0,
      buyers: a.buyers + d.buyers,
      qualified: a.qualified + d.qualified,
      won: a.won + d.won,
      spend: a.spend + d.spend,
    }),
    { sales: 0, orders: 0, visitors: 0, buyers: 0, qualified: 0, won: 0, spend: 0, made: 0 },
  );

const CHANNELS = [
  { channel: "Email", part: 0.31 },
  { channel: "Paid social", part: 0.26 },
  { channel: "Paid search", part: 0.19 },
  { channel: "Direct", part: 0.14 },
  { channel: "Search", part: 0.1 },
];
// Shares of a whole number that add up to it.
function split(whole: number, parts: number[]): number[] {
  const out = parts.map((p) => Math.floor(whole * p));
  out[0]! += whole - out.reduce((a, b) => a + b, 0);
  return out;
}

export function examplePerformance(side: Side, currency: string | null): Performance {
  const money = currency ?? "USD";
  const series = Array.from({ length: DAYS }, (_, i) => {
    const back = DAYS - 1 - i;
    const { day: _day, ...previous } = day(back + DAYS, side, 0.85);
    return { ...day(back, side, 0.9 + i / 100), previous };
  });
  const totals = add(series);
  const of = (k: keyof Totals) =>
    split(
      totals[k],
      CHANNELS.map((c) => c.part),
    );
  const [visitors, orders, qualified, won, sales] = [
    of("visitors"),
    of("orders"),
    of("qualified"),
    of("won"),
    of("sales"),
  ];
  const channels = CHANNELS.map((c, i) => ({
    channel: c.channel,
    visitors: visitors[i]!,
    orders: orders[i]!,
    qualified: qualified[i]!,
    won: won[i]!,
    sales: sales[i]!,
  }));
  const names =
    side === "leads"
      ? ["Monthly letter", "Free consultation", "Open day"]
      : ["Weekly picks", "Summer launch", "Best sellers"];
  const campaigns = names.map((campaign, i) => ({ ...channels[i]!, campaign }));
  const ads = campaigns.slice(1).map((c, i) => ({
    id: c.campaign,
    split: false,
    campaign: c.campaign,
    platform: i ? "google" : "meta",
    channel: c.channel,
    spend: split(totals.spend, [0.58, 0.42])[i]!,
    clicks: c.visitors,
    matched: true,
    orders: c.orders,
    won: c.won,
    sales: c.sales,
    made: null,
    fresh: 0,
  }));
  return {
    since: null,
    days: DAYS,
    from: series[0]!.day,
    to: series.at(-1)!.day,
    only: null,
    sites: 1,
    against: null,
    year: false,
    kind: side,
    views: [side],
    also: null,
    conversion: side === "leads" ? "Lead Created" : "Order Completed",
    currency: money,
    chosen: true,
    paid: [],
    bare: 0,
    blank: 0,
    refunds: { count: 0, amount: 0 },
    totals,
    previous: add(series.map((d) => d.previous)),
    series,
    channels,
    campaigns,
    products:
      side === "leads"
        ? []
        : split(totals.sales, [0.4, 0.27, 0.19, 0.14]).map((sold, i) => ({
            id: String(i),
            name: ["Linen shirt", "Canvas tote", "Wool scarf", "Leather belt"][i]!,
            units: Math.round(sold / 58),
            sales: sold,
          })),
    spend: {
      total: totals.spend,
      previous: null,
      currency: money,
      left: [],
      orders: ads.reduce((n, a) => n + a.orders, 0),
      won: ads.reduce((n, a) => n + a.won, 0),
      sales: ads.reduce((n, a) => n + a.sales, 0),
      made: null,
      fresh: 0,
      ended: [],
      elsewhere: null,
      campaigns: ads,
    },
    profit: { margin: null, known: false },
  };
}

export function exampleJourneys(side: Side): Journeys {
  const steps =
    side === "leads"
      ? ["Lead Created", "Lead Qualified", "Deal Won"]
      : ["Product Viewed", "Product Added", "Checkout Started", "Order Completed"];
  const reached = side === "leads" ? [2_400, 310, 140, 52] : [2_400, 1_560, 820, 430, 290];
  const parts = reached.map((n) =>
    split(
      n,
      CHANNELS.map((c) => c.part),
    ),
  );
  const done = reached.at(-1)!;
  return {
    days: DAYS,
    kind: side,
    views: [side],
    steps,
    reached,
    channels: CHANNELS.map((c, i) => ({ channel: c.channel, reached: parts.map((p) => p[i]!) })),
    took: split(done, [0.46, 0.27, 0.15, 0.08, 0.04]).map((people, i) => ({
      visit: i + 1,
      people,
      days: i ? i * 3 : null,
    })),
    pace: side === "leads" ? [4, 18] : [0, 0, 0],
  };
}
