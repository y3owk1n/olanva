import { lt, sql } from "drizzle-orm";
import { asSystem, events, ingestDedup, rollups, type Db } from "@olanva/db";

// Dedup only covers 24 hours (B7), so older ids can go.
export async function pruneIngestDedup(db: Db): Promise<number> {
  const gone = await asSystem(db, (tx) =>
    tx
      .delete(ingestDedup)
      .where(lt(ingestDedup.receivedAt, sql`now() - interval '24 hours'`))
      .returning({ id: ingestDedup.eventId }),
  );
  return gone.length;
}

// Routed events and their deliveries older than the retention window (OLANVA_EVENT_RETENTION_DAYS).
export async function pruneEvents(db: Db, days: number, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - days * 86_400_000);
  await asSystem(db, (tx) => tx.delete(events).where(lt(events.receivedAt, before)));
}

// D25: rollups cover the lookback (OLANVA_ROLLUP_DAYS) and no further.
export async function pruneRollups(db: Db, days: number, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  await asSystem(db, (tx) => tx.delete(rollups).where(lt(rollups.day, before)));
}
