import { inWorkspace, sourceDays } from "@olanva/db";
import { deriveEventId } from "@olanva/ids";
import { MAX_DEPTH, MAX_EVENT_BYTES, deeper, enqueue } from "@olanva/intake";
import { type Event, batchSchema, eventSchema, pathTypes } from "@olanva/spec";
import { sql } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { fromBrowser, leftOut } from "./browser.js";
import { type Deps, authenticate, readJson, tooMany, turnedAway } from "./deps.js";

async function accept(deps: Deps, c: Context, writeKey: unknown, raws: unknown[], sentAt?: unknown): Promise<Response> {
  const db = deps.db;
  const source = await authenticate(deps, c.req.raw, writeKey);
  if (!source) return c.json({ error: "unknown write key or bad secret" }, 401);
  // Browser sources take events only from their own sites (B3).
  // B345: taken and dropped, so nothing that sends keeps trying or gives up on this address.
  if (source.pausedAt) return c.json({ ok: true });
  if (source.type === "browser" && !source.origins.includes(c.req.header("origin") ?? "")) {
    await turnedAway(deps, source, c.req.header("origin"));
    return c.json({ error: "origin not allowed for this source" }, 403);
  }

  const over = tooMany(deps, c, source, raws.length);
  if (over) return over;
  // Told it went well, as one that is refused tries again.
  if (source.type === "browser") {
    const kind = leftOut(deps, c, source);
    if (kind) {
      await inWorkspace(db, source.workspaceId, (tx) =>
        tx
          .insert(sourceDays)
          .values({
            workspaceId: source.workspaceId,
            sourceId: source.id,
            day: deps.now().toISOString().slice(0, 10),
            [kind]: raws.length,
          })
          .onConflictDoUpdate({
            target: [sourceDays.sourceId, sourceDays.day],
            set: { [kind]: sql`${sourceDays[kind]} + ${raws.length}` },
          }),
      );
      return c.json({ ok: true });
    }
  }

  const events: Event[] = [];
  for (const [index, raw] of raws.entries()) {
    if (deeper(raw, MAX_DEPTH)) return c.json({ error: "event nested too deep", index }, 400);
    if (Buffer.byteLength(JSON.stringify(raw)) > MAX_EVENT_BYTES)
      return c.json({ error: "event too large", index }, 400);
    const parsed = eventSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "invalid event", index, issues: parsed.error.issues }, 400);
    // B286: the same id the browser SDK derives (D8), for a server that has no SDK to do it.
    const { dedupKey, ...event } = parsed.data as Event & { dedupKey?: unknown };
    if (dedupKey === undefined) events.push(parsed.data);
    else if (typeof dedupKey !== "string" || !dedupKey || dedupKey.length > 200)
      return c.json({ error: "dedupKey is text of 1 to 200 characters", index }, 400);
    else
      events.push({
        ...event,
        messageId:
          event.messageId ??
          deriveEventId(source.workspaceId, event.type === "track" ? String(event["event"]) : event.type, dedupKey),
      });
  }
  let purposes: string[] | undefined;
  await enqueue(
    deps,
    source,
    onTime(events, sentAt, deps.now()),
    source.type === "browser"
      ? {
          ownOrigin: c.req.header("sec-fetch-site") === "same-origin",
          says: async (list) => void (purposes = await fromBrowser(deps, c, source, list)),
        }
      : {},
  );
  return c.json({ ok: true, ...(purposes && { purposes }) });
}

// B364: a visitor's clock can be wrong by days, and an ad tool refuses what seems too old or hasn't
// happened. The sender says when it sent this, so how far off its clock is, is known.
const OFF = 60_000;

function onTime(events: Event[], sentAt: unknown, now: Date): Event[] {
  const sent = typeof sentAt === "string" ? Date.parse(sentAt) : Number.NaN;
  const off = now.getTime() - sent;
  const by = Math.abs(off) > OFF ? off : 0;
  return events.map((e) => {
    const at = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : Number.NaN;
    if (Number.isNaN(at) || (!by && at <= now.getTime())) return e;
    return { ...e, timestamp: new Date(Math.min(at + by, now.getTime())).toISOString() };
  });
}

export function eventRoutes(app: Hono, deps: Deps): void {
  // /v1/b is the path analytics.js uses for batches.
  for (const path of ["/v1/batch", "/v1/b"]) {
    app.post(path, async (c) => {
      const batch = batchSchema.safeParse(await readJson(c));
      if (!batch.success) return c.json({ error: "invalid batch", issues: batch.error.issues }, 400);
      return accept(deps, c, batch.data.writeKey, batch.data.batch, batch.data.sentAt);
    });
  }

  // Segment's single event paths (B2).
  for (const [letter, type] of Object.entries(pathTypes)) {
    app.post(`/v1/${letter}`, async (c) => {
      const body = await readJson(c);
      if (typeof body !== "object" || body === null || Array.isArray(body))
        return c.json({ error: "invalid event", index: 0 }, 400);
      const event = { type, ...body } as Record<string, unknown>;
      return accept(deps, c, event["writeKey"], [event], event["sentAt"]);
    });
  }
}
