// Visitors and sales by one fact of the visit, by the hour, and who came back.
import type { Tx } from "@olanva/db";
import { type SQL, sql } from "drizzle-orm";
import { type Touch, channelOf } from "./channels.js";
import { credit, kept } from "./credit.js";
import { gather, iso, who } from "./facts.js";
import { sitesOf } from "./sites.js";
import { type Model, type Window, roomy } from "./window.js";

export const BY = ["site", "page", "exit", "country", "device", "content", "term", "host"] as const;

export type By = (typeof BY)[number];

export type Broken = {
  name: string | null;
  // What an ad's id is called, when its platform's costs say (B382).
  title?: string;
  note: string | null;
  visitors: number;
  visits: number;
  quick: number;
  orders: number;
  won: number;
  sales: number;
};

// B320: the same visitors and sales by one fact of the visit: the page it began on, the country and so
// on. quick is how many visits opened one page and left within ten seconds. Where a visit ended says
// nothing of what brought a sale, so those pages carry none.
export async function breakdown(
  tx: Tx,
  w: Window,
  model: Model,
  by: By,
): Promise<{ days: number; kind: Window["kind"]; currency: string | null; rows: Broken[] }> {
  const { ws } = w;
  const leads = w.kind === "leads";
  const { currency } = w.money;
  await roomy(tx);
  const keep = await kept(tx, w, w.from);
  const name = sql.identifier(by);
  // An ad's name alone rarely says whose it was, nor a path which site it is on.
  const several = (by === "page" || by === "exit") && (await sitesOf(tx, ws)).size > 1;
  const note =
    by === "content" ? sql`campaign` : several ? sql.identifier(by === "page" ? "site" : "exit_site") : sql`null::text`;
  const sold = by !== "exit";
  if (sold) {
    await gather(tx, ws, leads ? ["lead", "won"] : ["order"], w.from, w.to, currency, !leads);
    await credit(tx, w, model, keep);
  }
  const rows = (
    await tx.execute<Broken>(sql`
      with came as (
        select name, note, count(*)::int as visitors, sum(visits)::int as visits, sum(quick)::int as quick from (
          select v.${name} as name, ${note} as note, ${who} as who, count(*) as visits, count(*) filter (where pages <= 1 and until - at < interval '10 seconds') as quick
          from visits v where workspace_id = ${ws} and until >= ${iso(w.from)} and at < ${iso(w.to)} and ${keep} group by 1, 2, 3
        ) x group by 1, 2
      ), sold as (${
        sold
          ? sql`select ${name} as name, ${note} as note, coalesce(sum(n) filter (where kind = ${leads ? "lead" : "order"}), 0)::int as orders, coalesce(sum(n) filter (where kind = 'won'), 0)::int as won, coalesce(sum(value) filter (where kind = ${leads ? "won" : "order"}), 0)::float8 as sales from ol_earned where found and at >= ${iso(w.from)} group by 1, 2`
          : sql`select null::text as name, null::text as note, 0 as orders, 0 as won, 0::float8 as sales where false`
      })
      select coalesce(c.name, s.name) as name, coalesce(c.note, s.note) as note, coalesce(visitors, 0) as visitors, coalesce(visits, 0) as visits, coalesce(quick, 0) as quick, coalesce(orders, 0) as orders, coalesce(won, 0) as won, coalesce(sales, 0) as sales
      from came c full join sold s on (coalesce(c.name, chr(31)), coalesce(c.note, chr(31))) = (coalesce(s.name, chr(31)), coalesce(s.note, chr(31)))
      order by sales desc, orders desc, visitors desc, 1 limit 100`)
  ).rows;
  const ids = by === "content" ? rows.flatMap((r) => (r.name ? [r.name] : [])) : [];
  if (ids.length) {
    const named = new Map(
      (
        await tx.execute<{ id: string; ad: string }>(
          sql`select distinct on (ad_id) ad_id as id, ad from ad_splits where workspace_id = ${ws} and ad_id = any(${sql.param(ids)}::text[]) order by ad_id, day desc`,
        )
      ).rows.map((r) => [r.id, r.ad]),
    );
    for (const r of rows) if (r.name && named.has(r.name)) r.title = named.get(r.name)!;
  }
  return { days: w.days, kind: w.kind, currency, rows };
}

// B327: visits begun and what sold, by the day of the week and the hour where the viewer is. day is 1
// for Monday to 7. A refund has no hour worth knowing, so sales here are before them.
export type Hour = { day: number; hour: number; visits: number; orders: number; sales: number };

export async function times(
  tx: Tx,
  w: Window,
  model: Model,
): Promise<{ days: number; kind: Window["kind"]; currency: string | null; hours: Hour[] }> {
  const leads = w.kind === "leads";
  await roomy(tx);
  const keep = await kept(tx, w, w.from);
  await gather(tx, w.ws, [leads ? "lead" : "order"], w.from, w.to, w.money.currency, false);
  if (w.only) await credit(tx, w, model, keep);
  const slot = (at: SQL) =>
    sql`extract(isodow from ${at} at time zone ${w.tz})::int as day, extract(hour from ${at} at time zone ${w.tz})::int as hour`;
  const hours = (
    await tx.execute<Hour>(sql`
      select day, hour, sum(visits)::int as visits, sum(orders)::int as orders, sum(sales)::float8 as sales from (
        select ${slot(sql`at`)}, count(*) as visits, 0 as orders, 0 as sales from visits v where workspace_id = ${w.ws} and at >= ${iso(w.from)} and at < ${iso(w.to)} and ${keep} group by 1, 2
        union all select ${slot(sql`at`)}, 0, sum(n), coalesce(sum(value), 0) from ol_sold group by 1, 2
      ) x group by 1, 2 order by 1, 2`)
  ).rows;
  return { days: w.days, kind: w.kind, currency: w.money.currency, hours };
}

// B324: the period's orders by whether it was the buyer's first, and how many first-time buyers buy
// again. A first order is the first one Olanva knows of, so orders are read from the start. Money
// given back counts with the order it was for.
export type Bought = { people: number; orders: number; sales: number };

export async function returning(tx: Tx, w: Window, model: Model) {
  const { ws } = w;
  const { currency } = w.money;
  const none: Bought = { people: 0, orders: 0, sales: 0 };
  const out = {
    days: w.days,
    currency,
    first: { ...none },
    again: { ...none },
    unknown: { ...none },
    within: [] as { days: number; of: number; came: number }[],
    typical: null as number | null,
  };
  if (w.kind === "leads") return out;
  await roomy(tx);
  await gather(tx, ws, ["order"], 0, w.to, currency, true);
  await tx.execute(sql`drop table if exists pg_temp.ol_buyers`);
  await tx.execute(
    sql`create temp table ol_buyers on commit drop as select person, min(at) filter (where k = 1) as first, min(at) filter (where k = 2) as second from (select person, at, row_number() over (partition by person order by at, id) as k from ol_sold where n = 1 and person is not null) o group by 1`,
  );
  await tx.execute(sql`delete from ol_sold where at < ${iso(w.from)}`);
  if (w.only) await credit(tx, w, model, await kept(tx, w, w.from));
  const rows = (
    await tx.execute<Bought & { who: "first" | "again" | "unknown" }>(sql`
      select case when b.person is null then 'unknown' when s.bought <= b.first then 'first' else 'again' end as who, count(distinct s.person) filter (where n = 1)::int as people, sum(n)::int as orders, coalesce(sum(value), 0)::float8 as sales
      from ol_sold s left join ol_buyers b on b.person = s.person group by 1`)
  ).rows;
  for (const { who: k, ...x } of rows) out[k] = x;
  // Of everyone, whatever the filter, and only those whose time to come back has fully passed.
  out.within = (
    await tx.execute<{ days: number; of: number; came: number }>(sql`
      select d as days, count(*)::int as of, count(*) filter (where second < first + make_interval(days => d))::int as came
      from ol_buyers cross join unnest(array[30, 60, 90]) d where first <= ${iso(w.to)} - make_interval(days => d) group by 1 order by 1`)
  ).rows;
  const [t] = (
    await tx.execute<{ typical: number | null }>(
      sql`select (extract(epoch from percentile_cont(0.5) within group (order by second - first)) / 86400)::float8 as typical from ol_buyers where second is not null`,
    )
  ).rows;
  out.typical = t?.typical ?? null;
  return out;
}

// B321: who is on the site now: anyone who did something in the last five minutes.
export async function here(tx: Tx, ws: string, now: number) {
  const several = (await sitesOf(tx, ws)).size > 1;
  const rows = (
    await tx.execute<Touch & { exit: string | null; country: string | null; n: number }>(
      sql`select source, medium, click, host, ${several ? sql`coalesce(exit_site, '') || exit` : sql`exit`} as exit, country, count(distinct person)::int as n from visits where workspace_id = ${ws} and until > ${iso(now - 5 * 60_000)} group by 1, 2, 3, 4, 5, 6`,
    )
  ).rows;
  const top = (f: (r: (typeof rows)[number]) => string | null) => {
    const m = new Map<string | null, number>();
    for (const r of rows) m.set(f(r), (m.get(f(r)) ?? 0) + r.n);
    return [...m]
      .map(([name, people]) => ({ name, people }))
      .sort((a, b) => b.people - a.people || (a.name ?? "").localeCompare(b.name ?? ""))
      .slice(0, 5);
  };
  return {
    people: rows.reduce((n, r) => n + r.n, 0),
    pages: top((r) => r.exit),
    channels: top(channelOf),
    countries: top((r) => r.country),
  };
}
