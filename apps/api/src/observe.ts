import { and, asc, desc, eq, gte, sql } from "drizzle-orm";
import { Hono } from "hono";
import { deliveries, events, sources } from "@fluxwren/db";
import { published } from "./drafts.js";
import { ApiError, type ApiDeps, type Env } from "./context.js";

const SKIP_WORDS: Record<string, string> = {
  duplicate: "another copy of this event was delivered",
  "no browser for a server event": "sent from a server, so there was no page to run the tag on",
  "nothing to send for this event": "the destination has nothing to send for this event",
};

export function observe(deps: ApiDeps) {
  const w = new Hono<Env>();

  // Recent events, by person or name.
  w.get("/events", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    const rows = await c.get("ws")((tx) =>
      tx
        .select({ eventId: events.eventId, source: sources.name, receivedAt: events.receivedAt, type: events.type, name: events.name, anonymousId: events.anonymousId, userId: events.userId })
        .from(events)
        .innerJoin(sources, eq(sources.id, events.sourceId))
        .where(
          and(
            eq(events.workspaceId, ws),
            q["anonymousId"] ? eq(events.anonymousId, q["anonymousId"]) : undefined,
            q["userId"] ? eq(events.userId, q["userId"]) : undefined,
            q["name"] ? eq(events.name, q["name"]) : undefined,
          ),
        )
        .orderBy(desc(events.id))
        .limit(Math.min(Number(q["limit"] ?? 50), 500)),
    );
    return c.json({ events: rows });
  });

  // B34: one event, each copy received, and each destination's delivery with payload and answer.
  w.get("/events/:eventId", async (c) => {
    const ws = c.get("member").workspaceId;
    const id = c.req.param("eventId");
    const [copies, rows] = await c.get("ws")((tx) =>
      Promise.all([
        tx
          .select({ source: sources.name, receivedAt: events.receivedAt, configVersion: events.configVersion, body: events.body })
          .from(events)
          .innerJoin(sources, eq(sources.id, events.sourceId))
          .where(and(eq(events.workspaceId, ws), eq(events.eventId, id)))
          .orderBy(asc(events.id)),
        tx.select().from(deliveries).where(and(eq(deliveries.workspaceId, ws), eq(deliveries.eventId, id))).orderBy(asc(deliveries.id)),
      ]),
    );
    if (copies.length === 0) throw new ApiError(404, "no event with that id in the last retention window");
    return c.json({
      eventId: id,
      copies,
      deliveries: rows.map((d) => ({
        destination: d.destination,
        path: d.path,
        status: d.status,
        skipReason: d.skipReason,
        attempts: d.attempts,
        nextAt: d.nextAt,
        fallback: d.fallback,
        configVersion: d.configVersion,
        payload: d.payload,
        response: d.response,
        // B132: the vendor's message, the field it names and the module's fix.
        error: d.lastError,
        updatedAt: d.updatedAt,
      })),
    });
  });

  // B129: delivery counts per destination and path for 24 hours and 7 days.
  w.get("/health", async (c) => {
    const ws = c.get("member").workspaceId;
    const now = deps.now();
    const { config } = await c.get("ws")((tx) => published(tx, ws));
    const windows = { "24h": 86_400_000, "7d": 7 * 86_400_000 };
    const out: Record<string, unknown> = {};
    for (const [label, ms] of Object.entries(windows)) {
      const rows = await c.get("ws")((tx) =>
        tx
          .select({ destination: deliveries.destination, path: deliveries.path, status: deliveries.status, skipReason: deliveries.skipReason, n: sql<number>`count(*)::int` })
          .from(deliveries)
          .where(and(eq(deliveries.workspaceId, ws), gte(deliveries.createdAt, new Date(now.getTime() - ms))))
          .groupBy(deliveries.destination, deliveries.path, deliveries.status, deliveries.skipReason),
      );
      const byDest: Record<string, any> = {};
      for (const r of rows) {
        const module = deps.catalogue[config.destinations[r.destination]?.module ?? ""];
        const d = (byDest[r.destination] ??= { title: module?.title ?? r.destination, paths: {} });
        const p = (d.paths[r.path] ??= { total: 0, statuses: {}, skipped: {} });
        p.total += r.n;
        const shown = r.status === "sent" ? (module?.sentLabel ?? "sent") : r.status === "fired" ? "tag fired" : r.status;
        p.statuses[shown] = (p.statuses[shown] ?? 0) + r.n;
        if (r.status === "skipped") {
          const why = SKIP_WORDS[r.skipReason ?? ""] ?? r.skipReason ?? "skipped";
          p.skipped[why] = (p.skipped[why] ?? 0) + r.n;
        }
      }
      out[label] = byDest;
    }
    return c.json({ at: now, windows: out });
  });

  return w;
}
