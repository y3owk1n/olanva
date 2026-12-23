import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { channelOf, type Touch } from "./channels.js";
import { credit, kept } from "./credit.js";
import { gather, iso, LOOKBACK } from "./facts.js";
import { roomy, type Model, type Window } from "./window.js";

const DAY = 86_400_000;

// B350: for each channel, how many sales it had a visit in without getting the credit. A count of what
// happened and never a share of a sale. Direct is left out, as it says nothing brought them.
export async function helped(
  tx: Tx,
  w: Window,
  model: Model,
): Promise<{ days: number; kind: Window["kind"]; of: number; rows: { channel: string; sales: number }[] }> {
  const main = w.kind === "leads" ? "lead" : "order";
  await roomy(tx);
  await gather(tx, w.ws, [main], w.from, w.to, w.money.currency, false);
  await credit(tx, w, model, await kept(tx, w, w.from));
  await tx.execute(sql`drop table if exists pg_temp.ol_steps`);
  await tx.execute(sql`create temp table ol_steps on commit drop as
    select distinct s.id, v.source, v.medium, v.click, v.host from ol_sold s
    join visits v on v.workspace_id = ${w.ws} and v.person = s.person and v.until > s.at - make_interval(days => ${LOOKBACK[w.kind]}::int) and v.at > s.at - make_interval(days => ${LOOKBACK[w.kind]}::int) and v.at <= s.at + interval '1 minute'
    where s.n = 1`);
  const way = (t: string) =>
    sql.raw(
      `concat_ws(chr(31), coalesce(${t}.source, ''), coalesce(${t}.medium, ''), coalesce(${t}.click, ''), coalesce(${t}.host, ''))`,
    );
  const ways = (
    await tx.execute<Touch & { way: string }>(
      sql`select ${way("x")} as way, source, medium, click, host from (select source, medium, click, host from ol_steps union select source, medium, click, host from ol_earned) x`,
    )
  ).rows;
  const names = JSON.stringify(ways.map((r) => ({ way: r.way, channel: channelOf(r) })));
  const rows = (
    await tx.execute<{ channel: string; sales: number }>(sql`
      with ways as materialized (select * from jsonb_to_recordset(${names}::jsonb) as x(way text, channel text))
      select c.channel, count(distinct s.id)::int as sales from ol_steps s join ways c on c.way = ${way("s")}
      left join ol_earned e on e.id = s.id and e.kind = ${main} and e.found left join ways g on g.way = ${way("e")}
      where c.channel <> 'Direct' and c.channel is distinct from g.channel group by 1 order by 2 desc, 1`)
  ).rows;
  const [all] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from ol_sold where n = 1`)).rows;
  return { days: w.days, kind: w.kind, of: all!.n, rows };
}

// A first order needs this long behind it, and this many of them, to say what follows one.
const ENOUGH = 20;
const YEAR = 365;
export type Worth = { channel: string; buyers: number; first: number; later: number };

// B351: what buyers spend from their first order on, by what brought that first order. Only buyers whose
// time has fully passed, over the past year, so a new channel isn't judged on last week. Money given
// back is off it. within is the longest time enough buyers have had, or null when none has.
export async function worth(
  tx: Tx,
  w: Window,
  model: Model,
): Promise<{ currency: string | null; within: number | null; buyers: number; rows: Worth[] }> {
  const { currency } = w.money;
  const none = { currency, within: null, buyers: 0, rows: [] };
  if (w.kind === "leads") return none;
  await roomy(tx);
  await gather(tx, w.ws, ["order"], 0, w.to, currency, true);
  await tx.execute(sql`drop table if exists pg_temp.ol_life`);
  await tx.execute(sql`create temp table ol_life on commit drop as
    select s.person, s.id, s.at, s.value from (select *, row_number() over (partition by person order by at, id) as k from ol_sold where n = 1 and person is not null) s where k = 1 and at > ${iso(w.to - YEAR * DAY)}`);
  const [ripe] = (
    await tx.execute<{ days: number }>(
      sql`select d as days from unnest(array[180, 90, 60, 30]) d where (select count(*) from ol_life where at <= ${iso(w.to)} - make_interval(days => d)) >= ${ENOUGH} order by 1 desc limit 1`,
    )
  ).rows;
  if (!ripe) return none;
  const within = ripe.days;
  await tx.execute(sql`delete from ol_life where at > ${iso(w.to)} - make_interval(days => ${within}::int)`);
  await tx.execute(sql`alter table ol_life add column later float8`);
  await tx.execute(sql`update ol_life l set later = x.v from (
    select l.id, coalesce(sum(s.value), 0) as v from ol_life l left join ol_sold s on s.person = l.person and s.id <> l.id and s.at <= l.at + make_interval(days => ${within}::int) group by 1) x where x.id = l.id`);
  // Only the first orders are credited.
  await tx.execute(sql`delete from ol_sold s where n <> 1 or not exists (select 1 from ol_life l where l.id = s.id)`);
  await credit(tx, { ...w, from: w.to - YEAR * DAY, only: undefined }, model, sql`true`);
  const rows = (
    await tx.execute<Touch & { found: boolean; buyers: number; first: number; later: number }>(sql`
      select e.found, e.source, e.medium, e.click, e.host, count(*)::int as buyers, coalesce(sum(l.value), 0)::float8 as first, coalesce(sum(l.later), 0)::float8 as later
      from ol_life l join ol_earned e on e.id = l.id group by 1, 2, 3, 4, 5`)
  ).rows;
  const by = new Map<string, Worth>();
  for (const r of rows) {
    const channel = r.found ? channelOf(r) : "Not known";
    const x = by.get(channel) ?? by.set(channel, { channel, buyers: 0, first: 0, later: 0 }).get(channel)!;
    x.buyers += r.buyers;
    x.first += r.first;
    x.later += r.later;
  }
  const list = [...by.values()].sort((a, b) => (b.first + b.later) / b.buyers - (a.first + a.later) / a.buyers);
  return { currency, within, buyers: list.reduce((n, x) => n + x.buyers, 0), rows: list };
}
