import { lt, sql } from "drizzle-orm";
import { asSystem, cspReports, rollups, type Db } from "@olanva/db";

const PART = 10_000;

// Dedup only covers 24 hours (B7), so older ids can go.
export async function pruneIngestDedup(db: Db): Promise<number> {
  let all = 0;
  for (let gone = PART; gone === PART; all += gone)
    gone =
      (
        await asSystem(db, (tx) =>
          tx.execute(
            sql`delete from ingest_dedup where ctid = any(array(select ctid from ingest_dedup where received_at < now() - interval '24 hours' limit ${PART}))`,
          ),
        )
      ).rowCount ?? 0;
  return all;
}

// Routed events and their deliveries older than the retention window (OLANVA_EVENT_RETENTION_DAYS).
// 0 keeps them for good (B393).
export async function pruneEvents(db: Db, days: number, now = new Date()): Promise<void> {
  if (!days) return;
  const before = new Date(now.getTime() - days * 86_400_000);
  // A few at a time, so a day of a busy site never holds the tables or fills the disk with one change.
  for (let gone = PART; gone === PART;)
    gone =
      (
        await asSystem(db, (tx) =>
          tx.execute(
            sql`delete from events where id = any(array(select id from events where received_at < ${before} order by received_at limit ${PART}))`,
          ),
        )
      ).rowCount ?? 0;
  for (let gone = PART; gone === PART;)
    gone =
      (
        await asSystem(db, (tx) =>
          tx.execute(
            sql`delete from visits where id = any(array(select id from visits where until < ${before} order by until limit ${PART}))`,
          ),
        )
      ).rowCount ?? 0;
}

// B133: Health shows a week of these, so older ones only take the room of new ones.
export async function pruneBlockedHosts(db: Db, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - 7 * 86_400_000);
  await asSystem(db, (tx) => tx.delete(cspReports).where(lt(cspReports.lastSeenAt, before)));
}

// D25: rollups cover the lookback (OLANVA_ROLLUP_DAYS) and no further.
export async function pruneRollups(db: Db, days: number, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  await asSystem(db, (tx) => tx.delete(rollups).where(lt(rollups.day, before)));
}
