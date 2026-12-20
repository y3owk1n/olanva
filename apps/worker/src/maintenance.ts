import { lt, sql } from "drizzle-orm";
import { ingestDedup, type Db } from "@fluxwren/db";

// Dedup only covers 24 hours (B7), so older ids can go.
export async function pruneIngestDedup(db: Db): Promise<number> {
  const gone = await db
    .delete(ingestDedup)
    .where(lt(ingestDedup.receivedAt, sql`now() - interval '24 hours'`))
    .returning({ id: ingestDedup.eventId });
  return gone.length;
}
