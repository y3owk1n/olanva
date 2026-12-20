import { and, asc, desc, eq, gte, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { deliveries, events, replays, sources } from "@fluxwren/db";
import type { DestinationModule } from "@fluxwren/destinations";
import { audit } from "./audit.js";
import { published } from "./drafts.js";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";
import { body } from "./body.js";

const SKIP_WORDS: Record<string, string> = {
  duplicate: "another copy of this event was delivered",
  "no browser for a server event": "sent from a server, so there was no page to run the tag on",
  "nothing to send for this event": "the destination has nothing to send for this event",
  filter: "the event lacks what the destination needs, such as its vendor cookies",
};

// B129: the words a status is shown in, such as "accepted by PostHog" or "tag fired".
function statusLabel(module: DestinationModule<any> | undefined, status: string): string {
  return status === "sent" ? (module?.sentLabel ?? "sent") : status === "fired" ? "tag fired" : status;
}

export function observe(deps: ApiDeps) {
  const w = new Hono<Env>();

  // Recent events. q finds a person (visitor or user id), an event name, an event id, or an order id.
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
            q["q"]
              ? or(
                  eq(events.anonymousId, q["q"]),
                  eq(events.userId, q["q"]),
                  eq(events.name, q["q"]),
                  eq(events.eventId, q["q"]),
                  eq(events.orderId, q["q"]),
                )
              : undefined,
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
    const { config } = await c.get("ws")((tx) => published(tx, ws));
    return c.json({
      eventId: id,
      copies,
      deliveries: rows.map((d) => ({
        destination: d.destination,
        path: d.path,
        status: d.status,
        label: statusLabel(deps.catalogue[config.destinations[d.destination]?.module ?? ""], d.status),
        skipReason: d.skipReason ? (SKIP_WORDS[d.skipReason] ?? d.skipReason) : null,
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
        const shown = statusLabel(module, r.status);
        p.statuses[shown] = (p.statuses[shown] ?? 0) + r.n;
        if (r.status === "skipped") {
          const why = SKIP_WORDS[r.skipReason ?? ""] ?? r.skipReason ?? "skipped";
          p.skipped[why] = (p.skipped[why] ?? 0) + r.n;
        }
      }
      out[label] = byDest;
    }
    // B134: events with a page's own id, as before consent, apart from the rest and not counted as visitors.
    const traffic: Record<string, unknown> = {};
    for (const [label, ms] of Object.entries(windows)) {
      const [t] = await c.get("ws")((tx) =>
        tx
          .select({
            events: sql<number>`count(*)::int`,
            beforeConsent: sql<number>`(count(*) filter (where ${events.ephemeral}))::int`,
            visitors: sql<number>`(count(distinct ${events.anonymousId}) filter (where not ${events.ephemeral}))::int`,
          })
          .from(events)
          .where(and(eq(events.workspaceId, ws), gte(events.receivedAt, new Date(now.getTime() - ms)))),
      );
      traffic[label] = t;
    }
    return c.json({ at: now, windows: out, traffic });
  });

  // The live event tail, as `fluxwren tail` shows it (B12), for this workspace only.
  w.get("/tail", (c) => {
    const ws = c.get("member").workspaceId;
    const f = c.req.query();
    return streamSSE(c, async (stream) => {
      const queue: string[] = [];
      let wake: (() => void) | undefined;
      const stop = await deps.tail.subscribe(ws, (e) => {
        if (f["source"] && e.src !== f["source"]) return;
        if (f["event"] && e.event !== f["event"]) return;
        if (f["id"] && e.anonymousId !== f["id"] && e.userId !== f["id"]) return;
        queue.push(JSON.stringify(e));
        wake?.();
      });
      stream.onAbort(stop);
      await stream.writeSSE({ event: "ready", data: "{}" });
      while (!stream.aborted) {
        while (queue.length) await stream.writeSSE({ event: "event", data: queue.shift()! });
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, 15_000);
        });
        if (!queue.length) await stream.writeSSE({ event: "ping", data: "{}" });
      }
      stop();
    });
  });

  // B36: queued here, run by the worker, which reads the raw log.
  w.post("/replays", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z
        .object({
          destinations: z.array(z.string()).min(1),
          mode: z.enum(["dead", "range"]),
          from: z.iso.datetime({ offset: true }).optional(),
          to: z.iso.datetime({ offset: true }).optional(),
          force: z.boolean().default(false),
        })
        .refine((r) => r.mode === "dead" || (r.from && r.to && r.from < r.to), { message: "a range replay needs from before to" }),
    );
    const now = deps.now();
    const [r] = await c.get("ws")(async (tx) => {
      const { config } = await published(tx, m.workspaceId);
      for (const d of b.destinations) if (!config.destinations[d]) throw new ApiError(400, `no published destination named ${d}`);
      const row = await tx
        .insert(replays)
        .values({ workspaceId: m.workspaceId, requestedBy: c.get("actor").email, destinations: b.destinations, mode: b.mode, from: b.from ? new Date(b.from) : null, to: b.to ? new Date(b.to) : null, force: b.force, createdAt: now })
        .returning();
      await audit(tx, m.workspaceId, c.get("actor"), now, "replay", b.destinations.join(", "), b);
      return row;
    });
    return c.json({ replay: r }, 202);
  });
  w.get("/replays", async (c) => {
    const rows = await c.get("ws")((tx) => tx.select().from(replays).where(eq(replays.workspaceId, c.get("member").workspaceId)).orderBy(desc(replays.id)).limit(50));
    return c.json({ replays: rows });
  });
  w.get("/replays/:id", async (c) => {
    const [r] = await c.get("ws")((tx) => tx.select().from(replays).where(and(eq(replays.workspaceId, c.get("member").workspaceId), eq(replays.id, Number(c.req.param("id"))))));
    if (!r) throw new ApiError(404, "no such replay");
    return c.json({ replay: r });
  });

  return w;
}
