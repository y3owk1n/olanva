// B382: what each ad in a campaign cost, beside what it brought.
import type { Tx } from "@olanva/db";
import { sql } from "drizzle-orm";
import { type Touch, platformOf, siteOf } from "./channels.js";
import { credit, kept } from "./credit.js";
import { DAY, type Kind, gather, iso } from "./facts.js";
import { campaignOf, costsOf, plain } from "./spend.js";
import { type Model, type Window, roomy } from "./window.js";

export type EachAd = {
  id: string;
  ad: string;
  groupId: string;
  group: string;
  spend: number;
  clicks: number;
  orders: number;
  won: number;
  sales: number;
};
export type EachAds = {
  currency: string | null;
  ads: EachAd[];
  // What the campaign cost that no ad of it accounts for.
  rest: number;
  // What the campaign brought by links that don't say which ad.
  untold: { orders: number; won: number; sales: number };
};

export async function eachAd(
  tx: Tx,
  w: Window,
  model: Model,
  of: { platform: string; campaign: string },
): Promise<EachAds> {
  const { ws } = w;
  const { currency } = w.money;
  const leads = w.kind === "leads";
  const local = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: w.tz }).format(new Date(at));
  const [from, to] = [local(w.from + DAY / 2), local(w.from + (w.days - 0.5) * DAY)];
  await roomy(tx);
  // Every campaign with a cost, as a link is given to one of them the same way it is on Performance.
  const costs = (await costsOf(tx, ws, currency, from, to)).filter((c) => c.spend !== null);
  const campaigns = new Map<string, { platform: string; id: string; spend: number; names: Set<string> }>();
  for (const c of costs) {
    const key = `${c.platform}\n${c.id}`;
    const x = campaigns.get(key) ?? { platform: c.platform, id: c.id, spend: 0, names: new Set([c.id]) };
    campaigns.set(key, x);
    x.spend += c.spend!;
    x.names.add(plain(c.campaign));
  }
  const mine = campaigns.get(`${of.platform}\n${of.campaign}`);
  const untold = { orders: 0, won: 0, sales: 0 };
  if (!mine) return { currency, ads: [], rest: 0, untold };

  const found = (
    await tx.execute<EachAd & { names: string[] }>(sql`
      select ad_id as id, group_id as "groupId", (array_agg(ad order by day desc))[1] as ad, (array_agg("group" order by day desc))[1] as "group", array_agg(distinct ad) as names,
        coalesce(sum(ol_convert(${ws}, spend::numeric, currency, ${currency}, day)), 0)::float8 as spend, sum(clicks)::int as clicks, 0 as orders, 0 as won, 0 as sales
      from ad_splits where workspace_id = ${ws} and platform = ${of.platform} and campaign_id = ${of.campaign} and day between ${from}::date and ${to}::date group by 1, 2 order by spend desc, 3`)
  ).rows;
  const ads = new Map(found.map(({ names: _, ...x }) => [`${x.groupId}\n${x.id}`, x]));
  // An id is one ad's alone. Two ads can share a name, and then neither is given the sale.
  const byId = new Map(found.map((x) => [x.id, x]));
  const byName = new Map<string, typeof found>();
  for (const x of found) for (const n of new Set(x.names.map(plain))) byName.set(n, [...(byName.get(n) ?? []), x]);
  const adOf = (content: string | null) => {
    if (!content) return undefined;
    const named = byName.get(plain(content)) ?? [];
    const x = byId.get(content) ?? (named.length === 1 ? named[0] : undefined);
    return x && ads.get(`${x.groupId}\n${x.id}`);
  };

  const main: Kind = leads ? "lead" : "order";
  await gather(tx, ws, leads ? ["lead", "won"] : ["order"], w.from, w.to, currency, !leads);
  await credit(tx, w, model, await kept(tx, w, w.from));
  const earned = (
    await tx.execute<Touch & { kind: Kind; campaign: string; content: string | null; n: number; sales: number }>(
      sql`select kind, source, medium, click, host, campaign, content, sum(n)::int as n, coalesce(sum(value), 0)::float8 as sales from ol_earned where found and campaign is not null and at >= ${iso(w.from)} group by 1, 2, 3, 4, 5, 6, 7`,
    )
  ).rows;
  for (const r of earned) {
    if (campaignOf([...campaigns.values()], r.campaign, platformOf(r) ?? siteOf(r)) !== mine) continue;
    const x = adOf(r.content) ?? untold;
    if (r.kind === main) x.orders += r.n;
    if (r.kind === "won") x.won += r.n;
    if (r.kind === (leads ? "won" : "order")) x.sales += r.sales;
  }
  const rest = mine.spend - found.reduce((n, x) => n + x.spend, 0);
  // Platforms round each ad's cost, so a sliver is no news.
  return { currency, ads: [...ads.values()], rest: rest > mine.spend / 100 ? rest : 0, untold };
}
