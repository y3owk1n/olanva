// Which visit a sale is put down to.
import { type Tx } from "@olanva/db";
import { type SQL, sql } from "drizzle-orm";
import { type Touch, channelOf } from "./channels.js";
import { LOOKBACK, NOT_KNOWN, happened, iso, known, person } from "./facts.js";
import type { Model, Window } from "./window.js";

// How a visit came, in one word for matching.
const wayOf = (r: Touch) => [r.source, r.medium, r.click, r.host].map((x) => x ?? "").join("\u001f");

// The visits a filter keeps, as a condition on a visit v. A channel is worked out here and not in the
// database, so it is first turned into the ways of coming that make it.
export async function kept(tx: Tx, w: Window, from: number): Promise<SQL> {
  if (!w.only) return sql`true`;
  const { channel, ...rest } = w.only;
  const parts = Object.entries(rest).map(([k, x]) =>
    x === "" ? sql`v.${sql.identifier(k)} is null` : sql`v.${sql.identifier(k)} = ${x}`,
  );
  if (channel !== undefined) {
    const ways = (
      await tx.execute<Touch>(
        sql`select source, medium, click, host from visits where workspace_id = ${w.ws} and until >= ${iso(from)} and at < ${iso(w.to)} group by 1, 2, 3, 4`,
      )
    ).rows;
    const ok = ways.filter((r) => channelOf(r) === channel).map(wayOf);
    parts.push(
      sql`concat_ws(chr(31), coalesce(v.source, ''), coalesce(v.medium, ''), coalesce(v.click, ''), coalesce(v.host, '')) = any(${sql.param(ok)}::text[])`,
    );
  }
  return sql`(${sql.join(parts, sql` and `)})`;
}

// Each thing in ol_sold with the visit that brought it (B247). A lead's later stages belong to what
// brought them before they became one (B251). With a filter, what another visit brought is taken out
// of ol_sold too, so every number after it is of the same visits.
export async function credit(tx: Tx, w: Window, model: Model, keep: SQL) {
  const { ws } = w;
  const look = LOOKBACK[w.kind];
  const leads = w.kind === "leads";
  await tx.execute(sql`drop table if exists pg_temp.ol_earned`);
  await tx.execute(sql`create temp table ol_earned on commit drop as
    with firsts as (select ${person} as person, min(${happened}) as at from events e ${known} where e.workspace_id = ${ws} and e.name = 'Lead Created' and ${leads}::boolean group by 1),
    anchored as (select s.*, least(s.bought, coalesce(f.at, s.bought)) as anchor from ol_sold s left join firsts f on f.person = s.person ${w.only ? sql`` : sql`where s.at >= ${iso(w.from)}`})
    select s.kind, s.id, s.at, s.value, s.n, s.made, s.new, v.person is not null as found, v.source, v.medium, v.campaign, v.click, v.host, v.content, v.term, v.site, v.page, v.country, v.device
    from anchored s left join lateral (
      select v.*, (source is null and click is null and host is null) as direct from visits v
      where workspace_id = ${ws} and v.person = s.person and v.until > s.anchor - make_interval(days => ${look}::int) and v.at > s.anchor - make_interval(days => ${look}::int) and v.at <= s.anchor + interval '1 minute' and v.at < ${iso(w.to)}
      order by ${pick(model)} limit 1
    ) v on true`);
  if (!w.only) return;
  await tx.execute(
    sql`delete from ol_earned v where not coalesce(${w.only.channel === NOT_KNOWN ? sql`not v.found` : sql`v.found and ${keep}`}, false)`,
  );
  await tx.execute(
    sql`delete from ol_sold s where not exists (select 1 from ol_earned e where e.kind = s.kind and e.id = s.id and e.n = s.n)`,
  );
}

export const pick = (model: Model) => (model === "last" ? sql`direct, v.at desc` : sql`v.at`);
