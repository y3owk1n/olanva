import { connectors } from "@olanva/catalogue";
import { decryptSecrets } from "@olanva/config";
import {
  type Tx,
  asSystem,
  connections,
  inWorkspace,
  sourceDays,
  sourceRejections,
  sourceState,
  sources,
} from "@olanva/db";
import { type Source, connectorEvent, enqueue, fromCodes, withCampaigns } from "@olanva/intake";
import type { Event } from "@olanva/spec";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Deps } from "./deps.js";

// B189: one webhook request counted for the day, and why it was rejected when it was.
async function tallySource(tx: Tx, source: Source, at: Date, rejected: string | undefined, sample: string) {
  const day = at.toISOString().slice(0, 10);
  const ws = source.workspaceId;
  await tx
    .insert(sourceDays)
    .values({ workspaceId: ws, sourceId: source.id, day, received: 1, rejected: rejected ? 1 : 0 })
    .onConflictDoUpdate({
      target: [sourceDays.sourceId, sourceDays.day],
      set: { received: sql`${sourceDays.received} + 1`, rejected: sql`${sourceDays.rejected} + excluded.rejected` },
    });
  if (rejected) {
    // A request that failed its signature may come from anyone, so none of it is kept.
    const kept = rejected === "unsigned" || rejected === "bad signature" ? null : sample.slice(0, 2000);
    await tx
      .insert(sourceRejections)
      .values({ workspaceId: ws, sourceId: source.id, reason: rejected, count: 1, lastSeenAt: at, sample: kept })
      .onConflictDoUpdate({
        target: [sourceRejections.sourceId, sourceRejections.reason],
        set: { count: sql`${sourceRejections.count} + 1`, lastSeenAt: at, sample: kept },
      });
  } else {
    await tx
      .insert(sourceState)
      .values({ sourceId: source.id, workspaceId: ws, lastOkAt: at })
      .onConflictDoUpdate({ target: sourceState.sourceId, set: { lastOkAt: at } });
  }
}

export function hookRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  // B354: some vendors ask an address to prove itself before they send to it.
  app.get("/v1/hooks/:source", async (c) => {
    const id = c.req.param("source");
    const [source] = z.uuid().safeParse(id).success
      ? await asSystem(db, (tx) =>
          tx
            .select()
            .from(sources)
            .where(and(eq(sources.id, id), isNull(sources.removedAt))),
        )
      : [];
    const module = source?.type === "connector" ? connectors[source.module ?? ""] : undefined;
    if (!source || module?.kind !== "webhook" || !module.greet) return c.json({ error: "no such webhook" }, 404);
    const [conn] =
      deps.secretKey && source.connection
        ? await inWorkspace(db, source.workspaceId, (tx) =>
            tx
              .select()
              .from(connections)
              .where(
                and(
                  eq(connections.workspaceId, source.workspaceId),
                  eq(connections.name, source.connection!),
                  isNull(connections.deletedAt),
                ),
              ),
          )
        : [];
    const answer = module.greet(
      c.req.query() as Record<string, string>,
      module.settings.parse(source.settings),
      conn ? decryptSecrets(deps.secretKey!, conn.secrets) : {},
    );
    if (answer === undefined) return c.json({ error: "refused" }, 403);
    return c.body(answer, 200, {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    });
  });

  // A connector's webhook (D27). Only a request the vendor signed gets in (B180). Each request is
  // counted received or rejected, with the reason, for the source's health (B189).
  app.post(
    "/v1/hooks/:source",
    bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: "body too large" }, 413) }),
    async (c) => {
      const id = c.req.param("source");
      const [source] = z.uuid().safeParse(id).success
        ? await asSystem(db, (tx) =>
            tx
              .select()
              .from(sources)
              .where(and(eq(sources.id, id), isNull(sources.removedAt))),
          )
        : [];
      const module = source?.type === "connector" ? connectors[source.module ?? ""] : undefined;
      if (!source || module?.kind !== "webhook") return c.json({ error: "no such webhook" }, 404);
      // Vendors drop an address that fails for a while, so a paused one still answers (B345).
      if (source.pausedAt) return c.json({ ok: true });
      const now = deps.now();
      // Signatures cover the bytes as sent, so they are read before any decoding.
      const raw = Buffer.from(await c.req.arrayBuffer());
      const body = raw.toString("utf8");
      const tally = (rejected?: string) =>
        inWorkspace(db, source.workspaceId, (tx) => tallySource(tx, source, now, rejected, body));
      const [conn] =
        deps.secretKey && source.connection
          ? await inWorkspace(db, source.workspaceId, (tx) =>
              tx
                .select()
                .from(connections)
                .where(
                  and(
                    eq(connections.workspaceId, source.workspaceId),
                    eq(connections.name, source.connection!),
                    isNull(connections.deletedAt),
                  ),
                ),
            )
          : [];
      const hook = { header: (n: string) => c.req.header(n), headers: c.req.header(), raw, body };
      const settings = module.settings.parse(source.settings);
      const refused = module.verify(hook, settings, conn ? decryptSecrets(deps.secretKey!, conn.secrets) : {}, now);
      if (refused) {
        await tally(refused);
        return c.json({ error: refused }, 401);
      }
      const mapped = module.hook(hook, settings);
      if ("rejected" in mapped) {
        // Signed, so the vendor sending it again would not help.
        await tally(mapped.rejected);
        return c.json({ ok: false, rejected: mapped.rejected });
      }
      if ("ignored" in mapped) {
        await tally();
        return c.json({ ok: true, ignored: mapped.ignored });
      }
      const whole = await withCampaigns(
        db,
        source.workspaceId,
        await fromCodes(db, source.workspaceId, mapped.events, now),
        { secretKey: deps.secretKey, fetch: deps.fetch, now },
      );
      const events = whole.map((e) => connectorEvent(source, e, now));
      if (events.some((e) => !e)) {
        await tally("the connector made an event that is not valid");
        return c.json({ ok: false, rejected: "the connector made an event that is not valid" });
      }
      await enqueue(deps, source, events as Event[]);
      await tally();
      return c.json({ ok: true });
    },
  );
}
