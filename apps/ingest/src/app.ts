import { createHash, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { auth as basicAuth } from "hono/utils/basic-auth";
import { ingestQueue, rawOutbox, sources, type Db } from "@fluxwren/db";
import { batchSchema, eventSchema, newEventId, toRawLogLine, type Event } from "@fluxwren/spec";

// Segment's limits: 500 KB a batch, 32 KB an event.
const MAX_BATCH_BYTES = 500 * 1024;
const MAX_EVENT_BYTES = 32 * 1024;

type Source = typeof sources.$inferSelect;

function sha256(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

async function authenticate(db: Db, req: Request, bodyWriteKey: unknown): Promise<Source | undefined> {
  const creds = basicAuth(req);
  const writeKey = creds?.username || (typeof bodyWriteKey === "string" ? bodyWriteKey : undefined);
  if (!writeKey) return undefined;
  const [source] = await db.select().from(sources).where(eq(sources.writeKey, writeKey));
  if (!source) return undefined;
  if (source.type === "server") {
    if (!source.secretHash || !creds?.password) return undefined;
    if (!timingSafeEqual(sha256(creds.password), Buffer.from(source.secretHash, "hex"))) return undefined;
  }
  return source;
}

export function createIngest(db: Db): Hono {
  const app = new Hono();

  app.use("/v1/*", bodyLimit({ maxSize: MAX_BATCH_BYTES, onError: (c) => c.json({ error: "batch too large" }, 413) }));

  app.post("/v1/batch", async (c) => {
    const body: unknown = await c.req.json().catch(() => undefined);
    const batch = batchSchema.safeParse(body);
    if (!batch.success) return c.json({ error: "invalid batch", issues: batch.error.issues }, 400);

    const source = await authenticate(db, c.req.raw, batch.data.writeKey);
    if (!source) return c.json({ error: "unknown write key or bad secret" }, 401);

    const events: Event[] = [];
    for (const [index, raw] of batch.data.batch.entries()) {
      if (Buffer.byteLength(JSON.stringify(raw)) > MAX_EVENT_BYTES) return c.json({ error: "event too large", index }, 400);
      const parsed = eventSchema.safeParse(raw);
      if (!parsed.success) return c.json({ error: "invalid event", index, issues: parsed.error.issues }, 400);
      events.push(parsed.data);
    }

    const receivedAt = new Date();
    const rcv = receivedAt.toISOString();
    const rows = events.map((e) => {
      const event = { ...e, messageId: e.messageId ?? newEventId() };
      return { event, line: toRawLogLine(event, source.workspaceId, source.id, rcv) };
    });

    // One transaction, so 200 means every event is queued and bound for the raw log (B1, B4).
    await db.transaction(async (tx) => {
      await tx.insert(ingestQueue).values(
        rows.map(({ event }) => ({
          workspaceId: source.workspaceId,
          sourceId: source.id,
          eventId: event.messageId,
          receivedAt,
          body: event,
        })),
      );
      await tx.insert(rawOutbox).values(
        rows.map(({ line }) => ({ workspaceId: source.workspaceId, sourceId: source.id, receivedAt, line })),
      );
    });
    return c.json({ ok: true });
  });

  return app;
}
