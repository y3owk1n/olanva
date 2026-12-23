import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { platformOf, siteOf, type Touch } from "./channels.js";
import { credit } from "./credit.js";
import { gather, iso, who } from "./facts.js";
import { costsOf, plain } from "./spend.js";
import { roomy, type Model, type Window } from "./window.js";
import { homesOf } from "./sites.js";

// B331: the pages a business sends people to, each with who began there and what they went on to do.
export type Watched = { id: string; site: string; path: string };
// spend is null when no cost carries the campaign's name, or when it opens other pages too. pages is
// how many it opens, as what an ad cost can't be split between them.
export type Bringer = {
  campaign: string;
  platform: string | null;
  visitors: number;
  orders: number;
  won: number;
  sales: number;
  spend: number | null;
  pages: number;
  costs: boolean;
};
export type Landing = {
  id: string;
  visitors: number;
  visits: number;
  quick: number;
  orders: number;
  won: number;
  sales: number;
  seenAt: string | null;
  spend: number | null;
  campaigns: Bringer[];
};

export async function landings(
  tx: Tx,
  w: Window,
  model: Model,
  list: Watched[],
): Promise<{
  days: number;
  from: string;
  to: string;
  kind: Window["kind"];
  views: Window["views"];
  currency: string | null;
  pages: Landing[];
  ideas: { url: string; site: string; path: string; visitors: number }[];
}> {
  const { ws, tz } = w;
  const leads = w.kind === "leads";
  const { currency } = w.money;
  await roomy(tx);
  await gather(tx, ws, leads ? ["lead", "won"] : ["order"], w.from, w.to, currency, !leads);
  await credit(tx, w, model, sql`true`);
  const texts = (l: string[]) => sql`${sql.param(l)}::text[]`;
  const watched = sql`unnest(${texts(list.map((p) => p.id))}, ${texts(list.map((p) => p.site))}, ${texts(list.map((p) => p.path))}) p(id, site, page)`;
  const recent = sql`v.until >= ${iso(w.from)} and v.at < ${iso(w.to)}`;
  // The visits that matter here, read once for all that follows: those to these pages, and those a
  // link or an ad brought to any.
  await tx.execute(sql`drop table if exists pg_temp.ol_came`);
  await tx.execute(sql`create temp table ol_came on commit drop as
    select p.id, v.site, v.page, v.source, v.medium, v.campaign, v.click, ${who} as who, v.pages <= 1 and v.until - v.at < interval '10 seconds' as quick, v.until as seen
    from visits v left join ${watched} on p.site = v.site and p.page = v.page
    where v.workspace_id = ${ws} and ${recent} and v.page is not null and (p.id is not null or v.campaign is not null or v.click is not null)`);
  await tx.execute(sql`analyze ol_came`);
  const main = leads ? "lead" : "order";
  const sold = sql`coalesce(sum(n) filter (where kind = ${main}), 0)::int as orders, coalesce(sum(n) filter (where kind = 'won'), 0)::int as won, coalesce(sum(value) filter (where kind = ${leads ? "won" : "order"}), 0)::float8 as sales`;
  const counts = (
    await tx.execute<Omit<Landing, "spend" | "campaigns">>(sql`
      with came as (
        select id, max(seen) as seen, count(*)::int as visitors, sum(visits)::int as visits, sum(quick)::int as quick from (
          select id, who, max(seen) as seen, count(*) as visits, count(*) filter (where quick) as quick from ol_came where id is not null group by 1, 2) x group by 1
      ), brought as (select p.id, ${sold} from ${watched} join ol_earned e on e.found and e.site = p.site and e.page = p.page and e.at >= ${iso(w.from)} group by 1)
      select p.id, coalesce(visitors, 0) as visitors, coalesce(visits, 0) as visits, coalesce(quick, 0) as quick, seen as "seenAt", coalesce(orders, 0) as orders, coalesce(won, 0) as won, coalesce(sales, 0) as sales
      from ${watched} left join came using (id) left join brought using (id)`)
  ).rows;

  // One nobody began on in these days may have been before, and a new one never.
  const quiet = list.filter((l) => counts.some((c) => c.id === l.id && !c.seenAt));
  if (quiet.length) {
    const seen = await tx.execute<{ id: string; seen: string }>(
      sql`select p.id, max(v.until) as seen from visits v join unnest(${texts(quiet.map((p) => p.id))}, ${texts(quiet.map((p) => p.site))}, ${texts(quiet.map((p) => p.path))}) p(id, site, page) on p.site = v.site and p.page = v.page where v.workspace_id = ${ws} and v.until < ${iso(w.from)} group by 1`,
    );
    for (const r of seen.rows) counts.find((c) => c.id === r.id)!.seenAt = r.seen;
  }

  // Every page the campaigns that open these open, so a cost shared with another is known to be.
  type Way = Touch & { campaign: string; site: string | null; page: string | null };
  const ways = (
    await tx.execute<Way & { id: string | null; n: number }>(sql`
      with here as (select distinct campaign from ol_came where id is not null and campaign is not null)
      select id, source, medium, campaign, click, null::text as host, site, page, count(*)::int as n
      from (select v.id, source, medium, campaign, click, site, page, who from ol_came v join here using (campaign) group by 1, 2, 3, 4, 5, 6, 7, 8) x group by 1, 2, 3, 4, 5, 7, 8`)
  ).rows;
  const earned = (
    await tx.execute<Way & { id: string; orders: number; won: number; sales: number }>(sql`
      select p.id, e.source, e.medium, e.campaign, e.click, null::text as host, e.site, e.page, ${sold}
      from ${watched} join ol_earned e on e.found and e.site = p.site and e.page = p.page and e.at >= ${iso(w.from)} where e.campaign is not null
      group by p.id, e.source, e.medium, e.campaign, e.click, e.site, e.page`)
  ).rows;

  const local = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at));
  const costs = await costsOf(tx, ws, currency, local(w.from), local(w.to - 1));
  // A campaign's cost by its name on the link, on its own platform when the link says which (B271).
  const costOf = (campaign: string, platform: string | null) => {
    const named = costs.filter((c) => c.id === campaign || plain(c.campaign) === plain(campaign));
    const mine = named.filter((c) => c.platform === platform);
    const them = mine.length ? mine : named.filter((c) => c.platform === "other");
    return them.length || platform ? them : new Set(named.map((c) => c.platform)).size === 1 ? named : [];
  };
  const name = (r: Way) => ({ campaign: r.campaign, platform: platformOf(r) ?? siteOf(r) });
  const key = (x: { campaign: string; platform: string | null }) => `${x.platform}\n${x.campaign}`;
  const opens = new Map<string, Set<string>>();
  for (const r of ways) {
    const k = key(name(r));
    (opens.get(k) ?? opens.set(k, new Set()).get(k)!).add(`${r.site}\n${r.page}`);
  }
  const pages = counts.map((c): Landing => {
    const by = new Map<string, Bringer>();
    const of = (r: Way) => {
      const x = name(r);
      const k = key(x);
      return (
        by.get(k) ??
        by
          .set(k, {
            ...x,
            visitors: 0,
            orders: 0,
            won: 0,
            sales: 0,
            spend: null,
            pages: opens.get(k)?.size ?? 1,
            costs: false,
          })
          .get(k)!
      );
    };
    for (const r of ways) if (r.id === c.id) of(r).visitors += r.n;
    for (const r of earned) if (r.id === c.id) for (const k of ["orders", "won", "sales"] as const) of(r)[k] += r[k];
    for (const x of by.values()) {
      const cost = costOf(x.campaign, x.platform);
      x.costs = cost.some((y) => y.amount > 0);
      if (x.costs && x.pages === 1 && cost.every((y) => y.spend !== null))
        x.spend = cost.reduce((n, y) => n + y.spend!, 0);
    }
    const campaigns = [...by.values()].sort(
      (a, b) => b.sales - a.sales || b.orders - a.orders || b.visitors - a.visitors,
    );
    const paid = campaigns.filter((x) => x.spend !== null);
    return {
      ...c,
      seenAt: c.seenAt && new Date(c.seenAt).toISOString(),
      spend: paid.length ? paid.reduce((n, x) => n + x.spend!, 0) : null,
      campaigns,
    };
  });

  // Where the links people tag open that nobody watches yet.
  const own = await homesOf(tx, ws);
  const ideas = (
    await tx.execute<{ site: string; path: string; visitors: number }>(sql`
      select site, page as path, count(*)::int as visitors from (
        select site, page, who from ol_came where id is null and (campaign is not null or click is not null) and site = any(${texts([...own.keys()])}) group by 1, 2, 3) x
      group by 1, 2 order by 3 desc, 1, 2 limit 5`)
  ).rows;
  return {
    days: w.days,
    from: local(w.from),
    to: local(w.to - 1),
    kind: w.kind,
    views: w.views,
    currency,
    pages: list.map((l) => pages.find((x) => x.id === l.id)!),
    ideas: ideas.map((i) => ({ url: `${own.get(i.site)}${i.path}`, ...i })),
  };
}
