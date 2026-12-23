import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { channelOf, type Touch } from "./channels.js";
import { credit, kept } from "./credit.js";
import { gather, happened, iso, known, person } from "./facts.js";
import { roomy, type Model, type Window } from "./window.js";

export const HEARD = "Heard About Us";
export type Heard = { answer: string; people: number; sales: number; clicks: { channel: string; people: number }[] };
const MOST = 12;

// B347: what buyers said brought them, beside what their clicks say of the same sales. An answer names
// the order it came after, and one that names none is of its person's latest. of is how many could
// have answered.
export async function heard(
  tx: Tx,
  w: Window,
  model: Model,
): Promise<{
  days: number;
  kind: Window["kind"];
  currency: string | null;
  of: number;
  answered: number;
  rows: Heard[];
  more: number;
}> {
  const { ws } = w;
  const main = w.kind === "leads" ? "lead" : "order";
  await roomy(tx);
  await gather(tx, ws, [main], w.from, w.to, w.money.currency, false);
  await credit(tx, w, model, await kept(tx, w, w.from));
  const rows = (
    await tx.execute<Touch & { key: string; answer: string; found: boolean | null; people: number; sales: number }>(sql`
      with said as (
        select distinct on (e.event_id) e.event_id, left(btrim(e.body->'properties'->>'answer'), 80) as answer, e.body->'properties'->>'of' as of, ${person} as person, ${happened} as at
        from events e ${known} where e.workspace_id = ${ws} and e.name = ${HEARD} and e.received_at >= ${iso(w.from)} and e.received_at < ${iso(w.to)} and btrim(coalesce(e.body->'properties'->>'answer', '')) <> '' order by e.event_id, e.id
      ), told as (
        select lower(d.answer) as key, d.answer, s.id, s.value from said d left join lateral (
          select id, value from ol_sold where n = 1 and (id = d.of or (d.of is null and person = d.person)) order by at desc limit 1
        ) s on true ${w.only ? sql`where s.id is not null` : sql``}
      )
      select key, mode() within group (order by answer) as answer, e.found, e.source, e.medium, e.click, e.host, count(*)::int as people, coalesce(sum(t.value), 0)::float8 as sales
      from told t left join ol_earned e on e.id = t.id and e.kind = ${main} group by key, e.found, e.source, e.medium, e.click, e.host`)
  ).rows;
  const [all] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from ol_sold where n = 1`)).rows;
  const by = new Map<
    string,
    { answer: string; most: number; people: number; sales: number; clicks: Map<string, number> }
  >();
  for (const r of rows) {
    const x =
      by.get(r.key) ?? by.set(r.key, { answer: r.answer, most: 0, people: 0, sales: 0, clicks: new Map() }).get(r.key)!;
    if (r.people > x.most) [x.answer, x.most] = [r.answer, r.people];
    x.people += r.people;
    x.sales += r.sales;
    const c = r.found ? channelOf(r) : "Not known";
    x.clicks.set(c, (x.clicks.get(c) ?? 0) + r.people);
  }
  const list = [...by.values()].sort(
    (a, b) => b.people - a.people || b.sales - a.sales || a.answer.localeCompare(b.answer),
  );
  return {
    days: w.days,
    kind: w.kind,
    currency: w.money.currency,
    of: all!.n,
    answered: list.reduce((n, x) => n + x.people, 0),
    more: Math.max(0, list.length - MOST),
    rows: list.slice(0, MOST).map(({ answer, people, sales, clicks }) => ({
      answer,
      people,
      sales,
      clicks: [...clicks].map(([channel, n]) => ({ channel, people: n })).sort((a, b) => b.people - a.people),
    })),
  };
}
