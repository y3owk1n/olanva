import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { gather, iso } from "./facts.js";
import { roomy } from "./window.js";
import { reportingCurrency } from "./currency.js";
import type { Side } from "./words.js";

// B335: two pages behind one link, and which brings more of what is wanted.
export type Arm = { visitors: number; did: number; sales: number };
// early: too few to say anything. close: enough, and no difference that stands out. a or b: that one
// does better. chance is how often two equal pages would look this far apart.
export type Verdict = { state: "early" | "close" | "a" | "b"; chance: number | null };

const FEW = 100;
const DID = 20;
// Sure enough to look at every day. A plain test looked at often names a winner between two equal pages
// far more than one time in twenty. This one keeps to that however often it is looked at (a mixture
// sequential test of two rates, set for a difference of about a third).
const RELATIVE = 0.3;
export function verdict(a: Arm, b: Arm): Verdict {
  const did = a.did + b.did;
  if (a.visitors < FEW || b.visitors < FEW || did < DID) return { state: "early", chance: null };
  const rate = did / (a.visitors + b.visitors);
  const spread = rate * (1 - rate) * (1 / a.visitors + 1 / b.visitors);
  const apart = b.did / b.visitors - a.did / a.visitors;
  const wide = (RELATIVE * rate) ** 2;
  const odds = spread
    ? Math.sqrt(spread / (spread + wide)) * Math.exp((apart ** 2 * wide) / (2 * spread * (spread + wide)))
    : 1;
  const chance = Math.min(1, 1 / odds);
  return { state: chance >= 0.05 ? "close" : apart > 0 ? "b" : "a", chance };
}

// Everyone counts for the page they were shown first, whatever they opened later, and buying counts
// from then on. Orders with no visitor known are in neither.
export async function testOf(
  tx: Tx,
  ws: string,
  t: { code: string; side: Side; from: number; to: number },
): Promise<{ a: Arm; b: Arm; currency: string | null } & Verdict> {
  const { currency } = await reportingCurrency(tx, ws);
  await roomy(tx);
  await gather(tx, ws, t.side === "shop" ? ["order"] : ["lead", "won"], t.from, t.to, currency, t.side === "shop");
  const rows = (
    await tx.execute<{ arm: "a" | "b" } & Arm>(sql`
      with shown as (select distinct on (person) person, right(test, 1) as arm, at from visits where workspace_id = ${ws} and test in (${`${t.code}.a`}, ${`${t.code}.b`}) and at >= ${iso(t.from)} and at < ${iso(t.to)} order by person, at, id),
      did as (select s.person, bool_or(o.kind = ${t.side === "shop" ? "order" : "lead"} and o.n = 1) as did, sum(o.value) filter (where o.kind = ${t.side === "shop" ? "order" : "won"}) as sales from shown s join ol_sold o on o.person = s.person and o.bought >= s.at group by 1)
      select arm, count(*)::int as visitors, count(*) filter (where did)::int as did, coalesce(sum(sales), 0)::float8 as sales from shown left join did using (person) group by 1`)
  ).rows;
  const none: Arm = { visitors: 0, did: 0, sales: 0 };
  const arm = (k: "a" | "b") => {
    const { visitors, did, sales } = rows.find((r) => r.arm === k) ?? none;
    return { visitors, did, sales };
  };
  const [a, b] = [arm("a"), arm("b")];
  return { a, b, currency, ...verdict(a, b) };
}
