import { sql } from "drizzle-orm";
import type { Tx } from "@fluxwren/db";

// Costs a person added, by file or by hand, with ad_costs' source as s. A connected account's own
// count over them on any day both have (B272).
export const fromFile = sql`(s.module = 'csv')`;

// D39: what a workspace reports in. Until its people choose, the one it is paid in most, over all it
// has, so it never changes with the days shown. Then what its ads cost.
export type Reporting = { currency: string | null; chosen: boolean };
export async function reportingCurrency(tx: Tx, ws: string): Promise<Reporting> {
  const [r] = (
    await tx.execute<{ chosen: string | null; paid: string | null; spent: string | null }>(sql`
      select w.currency as chosen,
        case when w.currency is null then (select upper(btrim(e.body->'properties'->>'currency')) from events e where e.workspace_id = w.id and e.name in ('Order Completed', 'Deal Won') and btrim(e.body->'properties'->>'currency') ~ '^[A-Za-z]{3}$' group by 1 order by count(*) desc, 1 limit 1) end as paid,
        case when w.currency is null then (select a.currency from ad_costs a where a.workspace_id = w.id group by 1 order by sum(a.spend) desc, 1 limit 1) end as spent
      from workspaces w where w.id = ${ws}`)
  ).rows;
  return { currency: r?.chosen ?? r?.paid ?? r?.spent ?? null, chosen: !!r?.chosen };
}
