import type { Money } from "@olanva/api-types";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AudienceRule } from "@olanva/config";
import { rollups, sources, workspaceRates, workspaces, type Tx } from "@olanva/db";
import { reportingCurrency } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { published } from "./published.js";

const KNOWN = new Set(Intl.supportedValuesOf("currency"));
export const CURRENCY = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => KNOWN.has(v), "a currency, such as USD");
const ALWAYS = "1970-01-01";

// The amounts in an audience's rule that name no currency, so mean whatever is reported in.
const bare = (r: AudienceRule): boolean =>
  "all" in r
    ? r.all.some(bare)
    : "any" in r
      ? r.any.some(bare)
      : "not" in r
        ? bare(r.not)
        : "event" in r
          ? !!r.valueSum && !r.valueSum.currency
          : false;

// Orders that came with an amount and no currency, by source.
const silentOrders = async (tx: Tx, ws: string) =>
  (
    await tx.execute<{ id: string; name: string; set: boolean; orders: number }>(sql`
      select s.id, s.name, s.currency is not null as set, count(distinct e.event_id)::int as orders from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.name in ('Order Completed', 'Deal Won')
        and coalesce(btrim(e.body->'properties'->>'currency'), '') = '' and coalesce(e.body->'properties'->>'value', e.body->'properties'->>'revenue', e.body->'properties'->>'total') is not null group by 1, 2, 3`)
  ).rows;

// The counts audiences read, whose amounts came with no currency, written down as one.
async function settle(tx: Tx, ws: string, currency: string): Promise<void> {
  await tx.execute(sql`insert into rollups (workspace_id, profile_id, event, day, dims, currency, count, value_sum)
    select workspace_id, profile_id, event, day, dims, ${currency}, count, value_sum from rollups where workspace_id = ${ws} and currency = ''
    on conflict (workspace_id, profile_id, event, day, dims, currency) do update set count = rollups.count + excluded.count, value_sum = rollups.value_sum + excluded.value_sum`);
  await tx.delete(rollups).where(and(eq(rollups.workspaceId, ws), eq(rollups.currency, "")));
}

// D39: changing what is reported in changes no amount. One that came with no currency was read as
// what was reported in, so a source that sends such has to say what it charges in first. It is never
// said for it, as ad tools are told it.
export async function reportIn(tx: Tx, ws: string, currency: string): Promise<void> {
  const before = await reportingCurrency(tx, ws);
  if (before.chosen && before.currency !== currency) {
    const silent = (await silentOrders(tx, ws)).filter((x) => !x.set);
    if (silent.length)
      throw new ApiError(
        409,
        `${silent.map((x) => `${x.orders} ${x.orders === 1 ? "order" : "orders"} from ${x.name}`).join(" and ")} came with no currency. Say what ${silent.length === 1 ? "it charges" : "they charge"} in first, or they would be read as ${currency}`,
      );
    await settle(tx, ws, before.currency!);
  }
  await tx.update(workspaces).set({ currency }).where(eq(workspaces.id, ws));
}

// A source said what it charges in. Counts that came with no currency are from it when no other
// source sends such.
export async function chargesIn(tx: Tx, ws: string, sourceId: string, currency: string): Promise<void> {
  const silent = await silentOrders(tx, ws);
  if (silent.every((x) => x.id === sourceId || x.set)) await settle(tx, ws, currency);
}

export function moneyRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  // What is reported in, every currency money came or went in over 90 days with what one is worth
  // now, and what each source charges in when an event doesn't say.
  w.get("/money", async (c) => {
    const ws = c.get("member").workspaceId;
    const now = deps.now();
    const today = now.toISOString().slice(0, 10);
    const since = new Date(now.getTime() - 90 * 86_400_000).toISOString();
    return c.json(
      answer<Money>(
        await c.get("ws")(async (tx) => {
          const { currency, chosen } = await reportingCurrency(tx, ws);
          const [used, list, own, [bank], { config }] = [
            (
              await tx.execute<{
                currency: string;
                orders: number;
                ads: boolean;
                bank: number | null;
                now: number | null;
              }>(sql`
              with used as (
                select currency, sum(orders)::int as orders, bool_or(ads) as ads from (
                  select upper(left(btrim(e.body->'properties'->>'currency'), 10)) as currency, count(distinct e.event_id) as orders, false as ads from events e
                    where e.workspace_id = ${ws} and e.name in ('Order Completed', 'Deal Won') and e.received_at >= ${since}::timestamptz and btrim(e.body->'properties'->>'currency') <> '' group by 1
                  union all select currency, 0, true from ad_costs where workspace_id = ${ws} and day >= ${since.slice(0, 10)}::date group by 1
                  union all select currency, 0, false from sources where workspace_id = ${ws} and currency is not null group by 1
                  union all select currency, 0, false from workspace_rates where workspace_id = ${ws} group by 1
                ) x group by 1
              )
              select currency, orders, ads, (ol_per_eur(${currency}, ${today}::date) / ol_per_eur(currency, ${today}::date))::float8 as bank, ol_convert(${ws}, 1, currency, ${currency}, ${today}::date)::float8 as now
              from used where currency is distinct from ${currency} order by orders desc, currency`)
            ).rows,
            await tx
              .select({
                id: sources.id,
                name: sources.name,
                type: sources.type,
                module: sources.module,
                currency: sources.currency,
              })
              .from(sources)
              .where(eq(sources.workspaceId, ws))
              .orderBy(sources.name),
            await tx
              .select()
              .from(workspaceRates)
              .where(eq(workspaceRates.workspaceId, ws))
              .orderBy(workspaceRates.since),
            (await tx.execute<{ day: string | null }>(sql`select max(day)::text as day from fx_rates`)).rows,
            await published(tx, ws),
          ] as const;
          const silent = await silentOrders(tx, ws);
          const [kept] = await tx.select({ margin: workspaces.margin }).from(workspaces).where(eq(workspaces.id, ws));
          return {
            currency,
            chosen,
            margin: kept?.margin ? Number(kept.margin) : null,
            ratesOf: bank?.day ?? null,
            used: used.map((u) => ({
              ...u,
              own: own
                .filter((r) => r.currency === u.currency)
                .map((r) => ({ since: r.since === ALWAYS ? null : r.since, worth: Number(r.worth), in: r.inCurrency })),
            })),
            sources: list.map((s) => ({ ...s, silent: silent.find((x) => x.id === s.id)?.orders ?? 0 })),
            // Live audiences whose amounts would now mean another currency.
            audiences: Object.values(config.audiences)
              .filter((a) => bare(a.rule))
              .map((a) => a.name),
          };
        }),
      ),
    );
  });

  // always: for every day there is, in place of what was set before. Otherwise from today on.
  w.put("/money/rates/:currency", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const currency = c.req.param("currency").trim().toUpperCase().slice(0, 10);
    const b = await body(
      c.req.raw,
      z.object({ worth: z.number().positive().max(1e12), always: z.boolean().default(false) }),
    );
    await c.get("ws")(async (tx) => {
      const target = (await reportingCurrency(tx, m.workspaceId)).currency;
      if (!target) throw new ApiError(422, "choose what you report in first");
      if (currency === target) throw new ApiError(422, `${currency} is what you report in`);
      const here = and(eq(workspaceRates.workspaceId, m.workspaceId), eq(workspaceRates.currency, currency));
      const [had] = await tx.select().from(workspaceRates).where(here).limit(1);
      if (b.always) await tx.delete(workspaceRates).where(here);
      const row = {
        workspaceId: m.workspaceId,
        currency,
        since: b.always || !had ? ALWAYS : deps.now().toISOString().slice(0, 10),
        worth: String(b.worth),
        inCurrency: target,
        updatedAt: deps.now(),
      };
      await tx
        .insert(workspaceRates)
        .values(row)
        .onConflictDoUpdate({
          target: [workspaceRates.workspaceId, workspaceRates.currency, workspaceRates.since],
          set: { worth: row.worth, inCurrency: target, updatedAt: row.updatedAt },
        });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "rate.set", currency, {
        worth: b.worth,
        in: target,
        always: b.always || !had,
      });
    });
    return c.json({ ok: true });
  });
  w.delete("/money/rates/:currency", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const currency = c.req.param("currency").trim().toUpperCase().slice(0, 10);
    await c.get("ws")(async (tx) => {
      await tx
        .delete(workspaceRates)
        .where(and(eq(workspaceRates.workspaceId, m.workspaceId), eq(workspaceRates.currency, currency)));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "rate.remove", currency);
    });
    return c.json({ ok: true });
  });
  return w;
}
