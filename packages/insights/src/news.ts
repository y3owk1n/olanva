import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { goalsOf } from "./goals.js";
import { gather, iso, who } from "./facts.js";
import { performance } from "./performance.js";
import { roomy, windowOf } from "./window.js";
import { goalLine, money, PLATFORM } from "./words.js";

// B334: what a person would want to be told of their numbers. Each thing has a name that stays the
// same while it lasts, so it is told once.
export type News = { id: string; text: string };

const DAY = 86_400_000;
const SPAN = 3;
// Orders, leads or visitors well under what these days of the week usually bring. The usual is the
// same three days in the four weeks before, and a fall has to stand out from how much those differ.
export async function falls(tx: Tx, ws: string, now: number, tz: string, percent: number): Promise<News[]> {
  await roomy(tx);
  const today = await windowOf(tx, ws, { days: 1, tz }, now);
  // Whole days, up to the end of yesterday.
  const end = today.from;
  const spans = Array.from({ length: 5 }, (_, i) => ({ from: end - (SPAN + 7 * i) * DAY, to: end - 7 * i * DAY }));
  const [first] = (
    await tx.execute<{ at: string | null }>(sql`select min(received_at) as at from events where workspace_id = ${ws}`)
  ).rows;
  if (!first?.at) return [];
  const known = spans.filter((s, i) => i === 0 || s.from >= new Date(first.at!).getTime());
  // Less than two weeks to go by is no usual.
  if (known.length < 3) return [];
  const news: News[] = [];
  const tell = (id: string, what: string, counts: number[]) => {
    const [n, ...before] = counts as [number, ...number[]];
    const usual = before.reduce((a, b) => a + b, 0) / before.length;
    const spread = Math.sqrt(before.reduce((a, b) => a + (b - usual) ** 2, 0) / Math.max(1, before.length - 1));
    if (usual < 10 || n > usual * (1 - percent / 100) || (usual - n) / Math.max(Math.sqrt(usual), spread) < 2.5) return;
    news.push({
      id,
      text: `${what} are down ${Math.round((1 - n / usual) * 100)}%: ${n.toLocaleString("en")} in the last ${SPAN} days, where ${Math.round(usual).toLocaleString("en")} is usual`,
    });
  };
  const kinds = today.views.map((v) => (v === "shop" ? (["order", "Orders"] as const) : (["lead", "Leads"] as const)));
  await gather(
    tx,
    ws,
    kinds.map(([k]) => k),
    known.at(-1)!.from,
    end,
    today.money.currency,
    false,
  );
  for (const [kind, what] of kinds) {
    const counts: number[] = [];
    for (const s of known)
      counts.push(
        (
          await tx.execute<{ n: number }>(
            sql`select coalesce(sum(n), 0)::int as n from ol_sold where kind = ${kind} and at >= ${iso(s.from)} and at < ${iso(s.to)}`,
          )
        ).rows[0]!.n,
      );
    tell(kind, what, counts);
  }
  const came: number[] = [];
  for (const s of known)
    came.push(
      (
        await tx.execute<{ n: number }>(
          sql`select count(distinct ${who})::int as n from visits where workspace_id = ${ws} and until >= ${iso(s.from)} and at < ${iso(s.to)}`,
        )
      ).rows[0]!.n,
    );
  tell("visitors", "Visitors", came);
  return news;
}

// Campaigns that cost this much or more in a week and brought nothing, of anything the business sells.
export async function wasted(
  tx: Tx,
  ws: string,
  now: number,
  tz: string,
  amount: number,
  currency: string | null,
): Promise<News[]> {
  const first = await windowOf(tx, ws, { days: 7, tz }, now);
  const reads = [await performance(tx, first, "last")];
  for (const view of first.views.slice(1))
    reads.push(await performance(tx, await windowOf(tx, ws, { days: 7, tz, view }, now), "last"));
  let most = amount;
  const target = first.money.currency;
  if (currency && target && currency !== target) {
    const [x] = (
      await tx.execute<{ v: number | null }>(
        sql`select ol_convert(${ws}, ${amount}::numeric, ${currency}, ${target}, now()::date)::float8 as v`,
      )
    ).rows;
    if (x?.v == null) return [];
    most = x.v;
  }
  const nothing = first.views.length > 1 ? "no orders or leads" : first.kind === "leads" ? "no leads" : "no orders";
  const key = (c: { platform: string; campaign: string }) => `${c.platform} ${c.campaign}`;
  const all = new Map(reads.flatMap((p) => p.spend?.campaigns ?? []).map((c) => [key(c), c]));
  // One that brings the other side of the business is in that side's list, with what it brought.
  const did = new Set(
    reads.flatMap((p) => [
      ...(p.spend?.campaigns ?? []).filter((c) => c.orders || c.won).map((c) => c.campaign),
      ...(p.spend?.elsewhere?.campaigns ?? []),
    ]),
  );
  return [...all.values()]
    .filter((c) => c.spend >= most && !did.has(c.campaign))
    .sort((a, b) => b.spend - a.spend)
    .map((c) => ({
      id: key(c),
      text: `${c.campaign}${c.platform === "other" ? "" : ` on ${PLATFORM[c.platform] ?? c.platform}`} cost ${money(c.spend, target)} in the last 7 days and brought ${nothing}${c.matched ? "" : ". No visit carries its name, so check that its links are tagged"}`,
    }));
}

// Goals this month won't reach at its pace.
export async function short(tx: Tx, ws: string, now: number): Promise<News[]> {
  const list = await goalsOf(tx, ws, now);
  return list.filter((g) => g.state === "behind").map((g) => ({ id: g.measure, text: goalLine(g).replace(/\.$/, "") }));
}
