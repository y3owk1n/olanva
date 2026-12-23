// What ads cost, beside what they brought.
import { type Tx } from "@olanva/db";
import { sql } from "drizzle-orm";
import { fromFile } from "./currency.js";
import type { Brought, Tagged } from "./performance.js";
import type { Spend } from "./words.js";

type Cost = {
  id: string;
  platform: string;
  campaign: string;
  channel: string;
  currency: string;
  amount: number;
  spend: number | null;
  clicks: number;
};

// What each ad campaign cost, by the ad accounts' own days. A file is passed over on a day the
// platform itself told of.
export const costsOf = async (
  tx: Tx,
  ws: string,
  currency: string | null,
  from: string,
  to: string,
): Promise<(Cost & { day: string })[]> =>
  (
    await tx.execute<Cost & { day: string }>(sql`
    select a.day::text as day, a.campaign_id as id, a.platform, (array_agg(a.campaign order by a.day desc))[1] as campaign, (array_agg(a.channel order by a.day desc))[1] as channel, a.currency, sum(a.spend)::float8 as amount, ol_convert(${ws}, sum(a.spend)::numeric, a.currency, ${currency}, a.day)::float8 as spend, sum(a.clicks)::int as clicks
    from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and a.day >= ${from}::date and a.day <= ${to}::date
      and not (${fromFile} and exists (select 1 from ad_costs b join sources t on t.id = b.source_id where b.workspace_id = a.workspace_id and b.platform = a.platform and b.day = a.day and t.module <> 'csv'))
    group by a.day, a.campaign_id, a.platform, a.currency`)
  ).rows;

const keyOf = (c: Cost) => `${c.platform}\n${c.id}`;

// A campaign's name as a link and an ad account might each write it.
export const plain = (n: string) =>
  n
    .toLowerCase()
    .replace(/[\s_+-]+/g, " ")
    .trim();

const names = (x: { names: Set<string> }, campaign: string) => x.names.has(campaign) || x.names.has(plain(campaign));
// The campaign a link means by what it names and whose ad it says it is. With nothing to tell two platforms'
// campaigns apart, neither is given the sale.
export function campaignOf<T extends { platform: string; names: Set<string> }>(
  rows: T[],
  campaign: string,
  platform: string | null,
): T | undefined {
  const named = rows.filter((r) => names(r, campaign));
  const other = named.find((r) => r.platform === "other");
  return platform
    ? (named.find((r) => r.platform === platform) ?? other)
    : (other ?? (named.length === 1 ? named[0] : undefined));
}

// Each ad campaign next to the sales that carry its name, or its id, on their link, and came by its
// own platform when the link says which (B271). A cost no rate is known for is named apart (D39).
// mine says which costs the total holds.
export function spendOf(
  costs: Cost[],
  before: Cost[] | null,
  currency: string | null,
  platforms: Map<string, Brought>,
  campaigns: Tagged[],
  other: Set<string>,
): { spend: Spend | null; mine: (c: Cost) => boolean } {
  const left = new Map<string, number>();
  for (const c of costs) if (c.spend === null) left.set(c.currency, (left.get(c.currency) ?? 0) + c.amount);
  if (!currency || !costs.some((c) => c.amount)) return { spend: null, mine: () => false };
  const rows = new Map<string, Spend["campaigns"][number] & { names: Set<string> }>();
  for (const c of costs) {
    if (c.spend === null) continue;
    const key = keyOf(c);
    const x =
      rows.get(key) ??
      rows
        .set(key, {
          id: c.id,
          split: false,
          campaign: c.campaign,
          platform: c.platform,
          channel: c.channel,
          spend: 0,
          clicks: 0,
          matched: false,
          orders: 0,
          won: 0,
          sales: 0,
          made: 0,
          fresh: 0,
          names: new Set([c.id]),
        })
        .get(key)!;
    x.spend += c.spend;
    x.clicks += c.clicks;
    x.names.add(plain(c.campaign));
  }
  // Sales a campaign's name ties to an ad whose platform the link doesn't say, such as a podcast's.
  const beside: Brought[] = [];
  const costly = new Set(costs.map((c) => c.platform));
  for (const c of campaigns) {
    const x = campaignOf([...rows.values()], c.campaign, c.platform);
    if (!x) continue;
    if (!c.paid || !costly.has(c.platform!)) beside.push(c);
    x.matched = true;
    x.orders += c.orders;
    x.won += c.won;
    x.sales += c.sales;
    x.made = (x.made ?? 0) + c.made;
    x.fresh += c.fresh;
  }
  const away = new Map([...rows].filter(([, x]) => !x.orders && !x.won && [...other].some((c) => names(x, c))));
  for (const id of away.keys()) rows.delete(id);
  const mine = (c: Cost) => c.spend !== null && !away.has(keyOf(c));
  const paid = [
    ...[...new Set(costs.filter(mine).map((c) => c.platform))].flatMap((p) => platforms.get(p) ?? []),
    ...beside,
  ];
  const sum = (k: keyof Brought) => paid.reduce((n, c) => n + c[k], 0);
  const add = (xs: { spend: number | null }[]) => xs.reduce((n, c) => n + (c.spend ?? 0), 0);
  if (!rows.size && !left.size) return { spend: null, mine: () => false };
  return {
    mine,
    spend: {
      total: add([...rows.values()]),
      previous: before && add(before.filter(mine)),
      currency,
      left: [...left].map(([c, amount]) => ({ currency: c, amount })),
      orders: sum("orders"),
      won: sum("won"),
      sales: sum("sales"),
      made: sum("made"),
      fresh: sum("fresh"),
      ended: [],
      elsewhere: away.size
        ? { campaigns: [...away.values()].map((x) => x.campaign), spend: add([...away.values()]) }
        : null,
      campaigns: [...rows.values()]
        .sort((a, b) => b.spend - a.spend)
        .slice(0, 12)
        .map(({ names: _, ...x }) => x),
    },
  };
}
