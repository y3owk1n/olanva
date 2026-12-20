import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { browserPlan, configSchema } from "@fluxwren/config";
import { catalogue } from "@fluxwren/destinations";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { auth as basicAuth } from "hono/utils/basic-auth";
import { asSystem, configVersions, inWorkspace, ingestDedup, ingestQueue, rawOutbox, receipts, sources, type Db } from "@fluxwren/db";
import { batchSchema, eventSchema, newEventId, pathTypes, TAIL_CHANNEL, toRawLogLine, type Event, type TailSummary } from "@fluxwren/spec";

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
  // The write key is what tells us the workspace, so this lookup spans them.
  const [source] = await asSystem(db, (tx) => tx.select().from(sources).where(eq(sources.writeKey, writeKey)));
  if (!source) return undefined;
  if (source.type === "server" && source.auth === "secret") {
    if (!source.secretHash || !creds?.password) return undefined;
    if (!timingSafeEqual(sha256(creds.password), Buffer.from(source.secretHash, "hex"))) return undefined;
  }
  return source;
}

async function accept(db: Db, c: Context, writeKey: unknown, raws: unknown[]): Promise<Response> {
  const source = await authenticate(db, c.req.raw, writeKey);
  if (!source) return c.json({ error: "unknown write key or bad secret" }, 401);
  // Browser sources take events only from their own sites (B3).
  if (source.type === "browser" && !source.origins.includes(c.req.header("origin") ?? "")) {
    return c.json({ error: "origin not allowed for this source" }, 403);
  }

  const events: Event[] = [];
  for (const [index, raw] of raws.entries()) {
    if (Buffer.byteLength(JSON.stringify(raw)) > MAX_EVENT_BYTES) return c.json({ error: "event too large", index }, 400);
    const parsed = eventSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "invalid event", index, issues: parsed.error.issues }, 400);
    events.push(parsed.data);
  }

  const receivedAt = new Date();
  const rcv = receivedAt.toISOString();
  // Repeats inside one batch count once.
  const byId = new Map<string, Event & { messageId: string }>();
  for (const e of events) {
    const event = { ...e, messageId: e.messageId ?? newEventId() };
    if (!byId.has(event.messageId)) byId.set(event.messageId, event);
  }

  // One transaction, so 200 means every event is queued and bound for the raw log (B1, B4).
  await inWorkspace(db, source.workspaceId, async (tx) => {
    // An id seen from this source in the last 24 hours is accepted and dropped (B7).
    const fresh = await tx
      .insert(ingestDedup)
      .values([...byId.keys()].map((eventId) => ({ workspaceId: source.workspaceId, sourceId: source.id, eventId, receivedAt })))
      .onConflictDoUpdate({
        target: [ingestDedup.sourceId, ingestDedup.eventId],
        set: { receivedAt },
        setWhere: sql`${ingestDedup.receivedAt} < now() - interval '24 hours'`,
      })
      .returning({ eventId: ingestDedup.eventId });
    if (fresh.length === 0) return;
    // Queue in the order the events came, which RETURNING does not promise (B9).
    const isFresh = new Set(fresh.map((r) => r.eventId));
    const rows = [...byId.values()]
      .filter((event) => isFresh.has(event.messageId))
      .map((event) => ({ event, line: toRawLogLine(event, source.workspaceId, source.id, rcv) }));
    await tx.insert(ingestQueue).values(
      rows.map(({ event }) => ({
        workspaceId: source.workspaceId,
        sourceId: source.id,
        eventId: event.messageId,
        receivedAt,
        body: event,
        ownOrigin: source.type === "browser" ? c.req.header("sec-fetch-site") === "same-origin" : null,
      })),
    );
    await tx.insert(rawOutbox).values(
      rows.map(({ line }) => ({ workspaceId: source.workspaceId, sourceId: source.id, receivedAt, line })),
    );
    // Sent on commit, for `fluxwren tail` (B12).
    const summaries = rows.map(({ event }): string => {
      const s: TailSummary = { ws: source.workspaceId, src: source.id, rcv, id: event.messageId, type: event.type };
      if (event.type === "track") s.event = event.event;
      if (event.anonymousId !== undefined) s.anonymousId = event.anonymousId;
      if (event.userId !== undefined) s.userId = event.userId;
      return JSON.stringify(s);
    });
    await tx.execute(sql`select pg_notify(${TAIL_CHANNEL}, s) from unnest(${sql.param(summaries)}::text[]) as s`);
  });
  return c.json({ ok: true });
}

// Bodies come as JSON whatever the content type (analytics.js sends text/plain).
async function readJson(c: Context): Promise<unknown> {
  return c.req.json().catch(() => undefined);
}

// The SDK core. The script reads its write key and path from its own src (B8).
const sdk = readFileSync(fileURLToPath(import.meta.resolve("@fluxwren/browser/sdk.js")), "utf8");

// Prebuilt browser parts by module name, read once (D16).
const partCache = new Map<string, string>();
function part(module: string): string {
  let js = partCache.get(module);
  if (js === undefined) {
    js = readFileSync(fileURLToPath(import.meta.resolve(`@fluxwren/destinations/browser/${module}.iife.js`)), "utf8");
    partCache.set(module, js);
  }
  return js;
}

const receiptsSchema = z.object({
  writeKey: z.string(),
  receipts: z
    .array(z.object({ eventId: z.string().min(1).max(200), destination: z.string().min(1).max(63), outcome: z.enum(["fired", "failed"]), error: z.string().max(500).optional() }))
    .max(500),
});

export function createIngest(db: Db): Hono {
  const app = new Hono();

  app.get("/v1/sdk.js", async (c) => {
    const key = c.req.query("k") ?? "";
    const [source] = await asSystem(db, (tx) => tx.select().from(sources).where(eq(sources.writeKey, key)));
    const type = { "content-type": "text/javascript; charset=utf-8" };
    if (!source) return c.body(`/* fluxwren: unknown write key ${JSON.stringify(key)} */\n`, 404, type);
    // The parts this source's published destinations run on the page, then the core (B11, B120).
    const [v] = await inWorkspace(db, source.workspaceId, (tx) =>
      tx.select({ body: configVersions.body }).from(configVersions).where(eq(configVersions.workspaceId, source.workspaceId)).orderBy(desc(configVersions.version)).limit(1),
    );
    const destinations = v && source.type === "browser" ? browserPlan(configSchema.parse(v.body), catalogue) : [];
    const parts = [...new Set(destinations.map((d) => d.module))].map(part);
    const config = JSON.stringify(JSON.stringify({ workspaceId: source.workspaceId, destinations }));
    const body = [...parts, sdk.replace(/(["'`])%%FW_CONFIG%%\1/, () => config)].join("\n");
    // Short enough that a publish reaches pages within B120's 60 seconds.
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    const headers = { ...type, "cache-control": "public, max-age=30", etag };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    return c.body(body, 200, headers);
  });

  app.use("/v1/*", bodyLimit({ maxSize: MAX_BATCH_BYTES, onError: (c) => c.json({ error: "batch too large" }, 413) }));
  // Proxies in front (Vercel caches by cache-control) must not cache event posts.
  app.post("/v1/*", async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });

  // What browser parts did on the page (B30). The worker matches them to deliveries.
  app.post("/v1/receipts", async (c) => {
    const parsed = receiptsSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "invalid receipts", issues: parsed.error.issues }, 400);
    const source = await authenticate(db, c.req.raw, parsed.data.writeKey);
    if (!source || source.type !== "browser") return c.json({ error: "unknown write key" }, 401);
    if (!source.origins.includes(c.req.header("origin") ?? "")) return c.json({ error: "origin not allowed for this source" }, 403);
    if (parsed.data.receipts.length) {
      const now = new Date();
      await inWorkspace(db, source.workspaceId, (tx) =>
        tx.insert(receipts).values(parsed.data.receipts.map((r) => ({ workspaceId: source.workspaceId, eventId: r.eventId, destination: r.destination, outcome: r.outcome, error: r.error ?? null, receivedAt: now }))),
      );
    }
    return c.json({ ok: true });
  });

  // /v1/b is the path analytics.js uses for batches.
  for (const path of ["/v1/batch", "/v1/b"]) {
    app.post(path, async (c) => {
      const batch = batchSchema.safeParse(await readJson(c));
      if (!batch.success) return c.json({ error: "invalid batch", issues: batch.error.issues }, 400);
      return accept(db, c, batch.data.writeKey, batch.data.batch);
    });
  }

  // Segment's single event paths (B2).
  for (const [letter, type] of Object.entries(pathTypes)) {
    app.post(`/v1/${letter}`, async (c) => {
      const body = await readJson(c);
      if (typeof body !== "object" || body === null || Array.isArray(body)) return c.json({ error: "invalid event", index: 0 }, 400);
      const event = { type, ...body } as Record<string, unknown>;
      return accept(db, c, event["writeKey"], [event]);
    });
  }

  return app;
}
