import { eq, sql } from "drizzle-orm";
import { goals, type Tx } from "@olanva/db";
import { gather } from "./facts.js";
import { performance } from "./performance.js";
import { windowOf } from "./window.js";
import { isCost, isMoney, MEASURES, sideOf, type Goal, type GoalState, type Measure } from "./words.js";

const DAY = 86_400_000;
const dayOf = (at: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at));
// The month it is there: its first day, today and how many days it has.
export function monthOf(at: number, tz: string): { first: string; today: string; days: number } {
  const today = dayOf(at, tz);
  const [y, m] = today.split("-").map(Number) as [number, number];
  return { first: `${today.slice(0, 8)}01`, today, days: new Date(Date.UTC(y, m, 0)).getUTCDate() };
}

// Each measure's number over some days, as Performance counts it.
export async function measured(
  tx: Tx,
  ws: string,
  between: { from: string; to: string },
  tz: string,
  now: number,
  want: readonly Measure[],
): Promise<{ values: Partial<Record<Measure, number | null>>; currency: string | null; from: number; to: number }> {
  const w = await windowOf(tx, ws, { days: 1, tz, between }, now);
  // A side the workspace no longer sells by has no number.
  const mine = want.filter((m) => w.views.includes(sideOf(m)));
  const values: Partial<Record<Measure, number | null>> = {};
  if (mine.some((m) => !isCost(m))) {
    await gather(tx, ws, ["order", "lead", "won"], w.from, w.to, w.money.currency, w.views.includes("shop"));
    const rows = (
      await tx.execute<{ kind: string; n: number; sales: number }>(
        sql`select kind, sum(n)::int as n, coalesce(sum(value), 0)::float8 as sales from ol_sold group by 1`,
      )
    ).rows;
    const of = (kind: string) => rows.find((r) => r.kind === kind) ?? { n: 0, sales: 0 };
    const all = { sales: of("order").sales, orders: of("order").n, leads: of("lead").n, won: of("won").sales };
    for (const m of mine) if (!isCost(m)) values[m] = all[m as keyof typeof all];
  }
  // What each costs needs the sales its ads brought, which only the whole report knows.
  for (const m of mine) {
    if (!isCost(m)) continue;
    const { spend } = await performance(
      tx,
      await windowOf(tx, ws, { days: 1, tz, view: sideOf(m), between }, now),
      "last",
    );
    // A few sales say little of what one costs.
    values[m] = spend && spend.orders >= 5 ? spend.total / spend.orders : null;
  }
  return { values, currency: w.money.currency, from: w.from, to: w.to };
}

export async function goalsOf(tx: Tx, ws: string, now: number): Promise<Goal[]> {
  const rows = await tx.select().from(goals).where(eq(goals.workspaceId, ws));
  if (!rows.length) return [];
  const tz = rows[0]!.tz;
  const { first, today, days } = monthOf(now, tz);
  const m = await measured(
    tx,
    ws,
    { from: first, to: today },
    tz,
    now,
    rows.map((r) => r.measure),
  );
  // How much of the month has gone, to the hour.
  const gone = Math.min(1, (m.to - m.from) / (days * DAY));
  const out: Goal[] = [];
  for (const measure of MEASURES) {
    const r = rows.find((x) => x.measure === measure);
    if (!r || !(measure in m.values)) continue;
    // Set in one currency and reported in another since, it is worth the same (D39).
    let amount = r.amount;
    if (r.currency && m.currency && r.currency !== m.currency) {
      const [x] = (
        await tx.execute<{ v: number | null }>(
          sql`select ol_convert(${ws}, ${r.amount}::numeric, ${r.currency}, ${m.currency}, ${today}::date)::float8 as v`,
        )
      ).rows;
      if (x?.v == null) continue;
      amount = x.v;
    }
    const value = m.values[measure] ?? null;
    const cost = isCost(measure);
    const heading = cost || value === null ? null : value / Math.max(gone, 1 / days);
    const state: GoalState = cost
      ? value === null
        ? "early"
        : value > amount * 1.1
          ? "behind"
          : "on"
      : value! >= amount
        ? "met"
        : gone * days < 3
          ? "early"
          : heading! < amount * 0.9
            ? "behind"
            : "on";
    out.push({
      measure,
      amount,
      now: value,
      heading,
      state,
      currency: isMoney(measure) ? m.currency : null,
      daysLeft: Math.max(0, days - Number(today.slice(8))),
    });
  }
  return out;
}
