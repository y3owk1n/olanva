import { sql, type SQL } from "drizzle-orm";
import type { AudienceRule, Config } from "@olanva/config";
import type { Tx } from "@olanva/db";

// D25: an audience rule as one SQL condition on the profile `p`. The worker and the builder's
// preview (B114) both run it, so they agree. now is passed in, so a window ends by the clock.
// currency: what the workspace reports in, for an amount with no currency of its own (D39).
type Ctx = { ws: string; now: Date; audiences: Config["audiences"]; currency: string | null };

const DAY = 86_400_000;
const text = sql`(t.value #>> '{}')`;
// A trait as a number or a date, or null when it is not one, so one bad value fails only its comparison.
const num = sql`(case when jsonb_typeof(t.value) = 'number' then (t.value)::numeric when ${text} ~ '^\\s*-?[0-9]{1,100}(\\.[0-9]{1,100})?\\s*$' then ${text}::numeric end)`;
const date = sql`ol_try_timestamptz(${text})`;
const CMP = { gt: sql`>`, gte: sql`>=`, lt: sql`<`, lte: sql`<=` } as const;

function trait(ctx: Ctx, name: string, cond: SQL): SQL {
  return sql`exists (select 1 from traits t where t.workspace_id = ${ctx.ws} and t.profile_id = p.id and t.name = ${name} and ${cond})`;
}

export function condition(rule: AudienceRule, ctx: Ctx): SQL {
  if ("all" in rule)
    return sql`(${sql.join(
      rule.all.map((r) => condition(r, ctx)),
      sql` and `,
    )})`;
  if ("any" in rule)
    return sql`(${sql.join(
      rule.any.map((r) => condition(r, ctx)),
      sql` or `,
    )})`;
  if ("not" in rule) return sql`(not ${condition(rule.not, ctx)})`;
  // Validation refuses a cycle, so another audience's rule is used in place.
  if ("audience" in rule) {
    const other = ctx.audiences[rule.audience];
    return other ? condition(other.rule, ctx) : sql`false`;
  }
  if ("event" in rule) {
    // The last `days` days, today included, by each event's own day.
    const since = new Date(ctx.now.getTime() - (rule.days - 1) * DAY).toISOString().slice(0, 10);
    const where = Object.entries(rule.where ?? {}).map(
      ([k, v]) => sql` and (case when r.dims <> '' then r.dims::jsonb ->> ${k} end) = ${v}`,
    );
    const from = sql`from rollups r where r.workspace_id = ${ctx.ws} and r.profile_id = p.id and r.event = ${rule.event} and r.day >= ${since}::date${sql.join(where, sql``)}`;
    const parts: SQL[] = [];
    if (rule.count && "atLeast" in rule.count)
      parts.push(sql`(select coalesce(sum(r.count), 0) ${from}) >= ${rule.count.atLeast}`);
    if (rule.count && "atMost" in rule.count)
      parts.push(sql`(select coalesce(sum(r.count), 0) ${from}) <= ${rule.count.atMost}`);
    if (rule.valueSum) {
      const sum = (rows: SQL) =>
        sql`(select coalesce(sum(ol_convert(${ctx.ws}, abs(r.value_sum)::numeric, nullif(r.currency, ''), ${rule.valueSum!.currency ?? ctx.currency}, r.day)), 0) ${rows})`;
      // What they spent is what they kept (B269).
      const back = sql`from rollups r where r.workspace_id = ${ctx.ws} and r.profile_id = p.id and r.event = 'Order Refunded' and r.day >= ${since}::date`;
      parts.push(
        sql`${sum(from)}${rule.event === "Order Completed" && !where.length ? sql` - ${sum(back)}` : sql``} > ${rule.valueSum.over}`,
      );
    }
    if (!parts.length) parts.push(sql`exists (select 1 ${from})`);
    return sql`(${sql.join(parts, sql` and `)})`;
  }
  switch (rule.op) {
    case "equals":
      return trait(ctx, rule.trait, sql`${text} = ${String(rule.value)}`);
    case "in":
      return trait(
        ctx,
        rule.trait,
        sql`${text} in (${sql.join(
          rule.value.map((v) => sql`${String(v)}`),
          sql`, `,
        )})`,
      );
    case "contains":
      return trait(
        ctx,
        rule.trait,
        sql`(case jsonb_typeof(t.value) when 'array' then t.value ? ${rule.value} when 'string' then strpos(lower(${text}), lower(${rule.value})) > 0 else false end)`,
      );
    case "exists":
      return trait(ctx, rule.trait, sql`jsonb_typeof(t.value) <> 'null'`);
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return trait(ctx, rule.trait, sql`${num} ${CMP[rule.op]} ${rule.value}`);
    case "before":
      return trait(ctx, rule.trait, sql`${date} < ${new Date(rule.value)}`);
    case "after":
      return trait(ctx, rule.trait, sql`${date} > ${new Date(rule.value)}`);
    case "withinDays":
      return trait(
        ctx,
        rule.trait,
        sql`${date} >= ${new Date(ctx.now.getTime() - rule.days * DAY)} and ${date} <= ${ctx.now}`,
      );
    case "olderThanDays":
      return trait(ctx, rule.trait, sql`${date} < ${new Date(ctx.now.getTime() - rule.days * DAY)}`);
  }
}

// The live profiles a rule holds now.
export function membersSql(rule: AudienceRule, ctx: Ctx): SQL {
  return sql`select p.id from profiles p where p.workspace_id = ${ctx.ws} and p.merged_into is null and ${condition(rule, ctx)}`;
}

// B114: how many a rule holds now, and how many have an email or phone a vendor can match.
export async function audienceSize(tx: Tx, rule: AudienceRule, ctx: Ctx): Promise<{ size: number; reachable: number }> {
  await tx.execute(sql`set local statement_timeout = '30s'`);
  const [row] = (
    await tx.execute<{ size: number; reachable: number }>(sql`with m as (${membersSql(rule, ctx)})
      select count(*)::int as size,
        count(*) filter (where exists (select 1 from identifiers i where i.workspace_id = ${ctx.ws} and i.profile_id = m.id and i.type in ('email', 'phone')))::int as reachable
      from m`)
  ).rows;
  return row ?? { size: 0, reachable: 0 };
}
