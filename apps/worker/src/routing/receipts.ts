import { sql } from "drizzle-orm";
import { asSystem, type Db } from "@fluxwren/db";

const DAY_MS = 86_400_000;

// B30: a receipt marks its browser delivery fired or failed. A browser delivery
// with no receipt after 24 hours is unconfirmed. Receipts wait up to 24 hours
// for the router to make their delivery.
export async function applyReceipts(db: Db, now: Date): Promise<number> {
  const day = new Date(now.getTime() - DAY_MS);
  return asSystem(db, async (tx) => {
    const applied = await tx.execute<{ id: number }>(sql`
      with matched as (
        update deliveries d
        set status = r.outcome,
            last_error = case when r.error is null then null else jsonb_build_object('message', r.error) end,
            updated_at = ${now}
        from receipts r
        where r.workspace_id = d.workspace_id and r.event_id = d.event_id and r.destination = d.destination
          and d.path = 'browser' and d.status = 'pending'
        returning r.id
      )
      delete from receipts where id in (select id from matched) or received_at < ${day}
      returning id`);
    await tx.execute(sql`
      update deliveries set status = 'unconfirmed', updated_at = ${now}
      where path = 'browser' and status = 'pending' and created_at < ${day}`);
    return applied.rows.length;
  });
}
