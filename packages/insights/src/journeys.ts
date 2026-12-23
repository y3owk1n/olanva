// How people get from the first visit to a sale.
import { type Tx } from "@olanva/db";
import { sql } from "drizzle-orm";
import { type Touch, channelOf } from "./channels.js";
import { kept, pick } from "./credit.js";
import { DAY, LOOKBACK, STEPS, happened, iso, known, person, sales, who } from "./facts.js";
import { type Model, type Window, roomy } from "./window.js";

// A workspace's usual steps. A stage its CRM never sends is left out, and one CRM converts a lead
// where another qualifies it.
export async function usual(tx: Tx, w: Window): Promise<string[]> {
  if (w.kind === "shop") return [...STEPS.shop];
  const sent = new Set(
    (
      await tx.execute<{ name: string }>(
        sql`select distinct name from events where workspace_id = ${w.ws} and name in ('Lead Qualified', 'Lead Converted', 'Deal Won')`,
      )
    ).rows.map((r) => r.name),
  );
  return STEPS.leads.flatMap((s, i) =>
    i === 0 || sent.has(s) ? [s] : s === "Lead Qualified" && sent.has("Lead Converted") ? ["Lead Converted"] : [],
  );
}

// B248: how far each visitor got, by the channel that brought them.
export async function journeys(tx: Tx, w: Window, model: Model, steps: string[]) {
  const { ws } = w;
  const at = sql.join(
    steps.map((s, i) => sql`when ${s} then ${i + 1}::int`),
    sql` `,
  );
  const names = sql.join(
    steps.map((s) => sql`${s}`),
    sql`, `,
  );
  const firsts = sql.join(
    steps.map((_, i) => sql`min(at) filter (where step = ${i + 1}::int) as ${sql.raw(`s${i}`)}`),
    sql`, `,
  );
  const look = LOOKBACK[w.kind];
  await roomy(tx);
  // Everyone who took a step on these days: how far they got, and when they first took each, going
  // back as far as a visit can earn what came after it.
  await tx.execute(sql`drop table if exists pg_temp.ol_did`);
  await tx.execute(sql`create temp table ol_did on commit drop as
    with did as materialized (
      select hashtextextended(${person}, 0) as who, case e.name ${at} end as step, e.ephemeral, e.received_at, ${happened} as at from events e ${known}
      where e.workspace_id = ${ws} and e.name in (${names}) and e.received_at >= ${iso(w.from - look * DAY)} and e.received_at < ${iso(w.to)}
    )
    select who, max(step) filter (where at >= ${iso(w.from)} and at < ${iso(w.to)} and not ephemeral) as reached, ${firsts}
    from did where who is not null group by 1 having max(received_at) >= ${iso(w.from)}`);
  await tx.execute(sql`analyze ol_did`);
  const rows = (
    await tx.execute<Touch & { reached: number; n: number }>(sql`
      with came as (
        select distinct on (who) who, source, medium, click, host
        from (select ${who} as who, greatest(at, ${iso(w.from)}) as at, source, medium, click, host, (source is null and click is null and host is null) as direct from visits v where workspace_id = ${ws} and until >= ${iso(w.from)} and at < ${iso(w.to)} and ${await kept(tx, w, w.from)}) v
        order by who, ${pick(model)}
      )
      select source, medium, click, host, coalesce(reached, 0) as reached, count(*)::int as n from came left join ol_did using (who) group by 1, 2, 3, 4, 5`)
  ).rows;
  // reached[i] is how many got to step i or past it. The first is everyone who came.
  const channels = new Map<string, number[]>();
  for (const r of rows) {
    const c = channelOf(r);
    const x = channels.get(c) ?? channels.set(c, Array(steps.length + 1).fill(0)).get(c)!;
    for (let i = 0; i <= r.reached; i++) x[i]! += r.n;
  }
  const list = [...channels]
    .map(([channel, reached]) => ({ channel, reached }))
    .sort((a, b) => b.reached[0]! - a.reached[0]! || a.channel.localeCompare(b.channel));

  // For the people who bought, or for leads got in touch: which visit it was, and how long after
  // the first.
  const last = w.kind === "leads" ? steps[0]! : steps.at(-1)!;
  const took = (
    await tx.execute<{ visit: number; n: number; days: number }>(sql`
      with ${sales(ws, last, w.from, w.to, w.money.currency)},
      firsts as (select person, min(at) as at from sales where person is not null group by 1),
      counted as (
        select v.visit, extract(epoch from (f.at - v.first)) / 86400 as days from firsts f cross join lateral (
          select count(*)::int as visit, greatest(min(at), ${iso(w.from - look * DAY)}) as first from visits where workspace_id = ${ws} and person = f.person and until >= ${iso(w.from - look * DAY)} and at <= f.at + interval '1 minute' and at < ${iso(w.to)}) v
        where v.visit > 0)
      select least(visit, 5) as visit, count(*)::int as n, percentile_cont(0.5) within group (order by days)::float8 as days from counted group by 1 order by 1`)
  ).rows;
  // The usual days from one step to the next, for those who took both (B251).
  const waits = steps
    .slice(1)
    .map(
      (_, i) =>
        `percentile_cont(0.5) within group (order by extract(epoch from (s${i + 1} - s${i})) / 86400) filter (where s${i + 1} >= s${i})::float8 as w${i}`,
    )
    .join(", ");
  const [pace] = waits
    ? (await tx.execute<Record<string, number | null>>(sql`select ${sql.raw(waits)} from ol_did`)).rows
    : [];
  return {
    days: w.days,
    kind: w.kind,
    views: w.views,
    model,
    steps,
    reached: Array.from({ length: steps.length + 1 }, (_, i) => list.reduce((n, c) => n + c.reached[i]!, 0)),
    channels: list,
    took: Array.from({ length: 5 }, (_, i) => ({
      visit: i + 1,
      people: took.find((t) => t.visit === i + 1)?.n ?? 0,
      days: took.find((t) => t.visit === i + 1)?.days ?? null,
    })),
    pace: steps.slice(1).map((_, i) => pace?.[`w${i}`] ?? null),
  };
}
