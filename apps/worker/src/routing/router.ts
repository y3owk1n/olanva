import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { EMPTY_CONFIG, eventKey, identifiersOf, identityRules, renamed, route, sendable } from "@fluxwren/config";
import { parseDuration, type DestinationModule } from "@fluxwren/destinations";
import { asSystem, deliveries, events, idHash, ingestQueue, sourceDays, sources, suppressed, type Tx } from "@fluxwren/db";
import { commerce } from "@fluxwren/spec/standard";
import type { Clock } from "./clock.js";
import { noBrowserConsent, profilePurposes, profileStep } from "./profile.js";
import type { VersionCache } from "./versions.js";

type Body = Record<string, any>;
type Row = typeof ingestQueue.$inferSelect;
type NewDelivery = typeof deliveries.$inferInsert;

const DEFAULT_WAIT = "10m";

// An order id is a string or a number in practice. Anything else is not searchable.
function orderId(body: Body): string | null {
  const v = body["properties"]?.["order_id"];
  return typeof v === "string" || typeof v === "number" ? String(v) : null;
}

export { eventKey };

export type RouterDeps = {
  db: Parameters<typeof asSystem>[0];
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  now: Clock;
};

// Takes queued events and records each one with its deliveries and skips (prd/architecture.md, Router order).
export async function routeBatch(deps: RouterDeps, limit = 500): Promise<number> {
  const now = deps.now();
  return asSystem(deps.db, async (tx) => {
    const rows = await tx
      .select()
      .from(ingestQueue)
      .where(or(isNull(ingestQueue.lockedUntil), lt(ingestQueue.lockedUntil, now)))
      .orderBy(asc(ingestQueue.id))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (rows.length === 0) return 0;
    // One router at a time per workspace, taken in order, so two batches whose events share
    // identifiers wait for each other instead of deadlocking on them.
    for (const ws of [...new Set(rows.map((r) => r.workspaceId))].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`route:${ws}`}, 0))`);
    const srcRows = await tx.select({ id: sources.id, name: sources.name, type: sources.type, country: sources.country, currency: sources.currency }).from(sources).where(inArray(sources.id, [...new Set(rows.map((r) => r.sourceId))]));
    const src = new Map(srcRows.map((s) => [s.id, s]));
    for (const row of rows) {
      try {
        await tx.transaction((sp) => routeOne(deps, sp, row, src.get(row.sourceId)!, now));
        await tx.delete(ingestQueue).where(eq(ingestQueue.id, row.id));
      } catch (err) {
        // Park a poison event for an hour instead of blocking the queue.
        process.stderr.write(`routing event ${row.eventId} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
        await tx.update(ingestQueue).set({ lockedUntil: new Date(now.getTime() + 3_600_000) }).where(eq(ingestQueue.id, row.id));
      }
    }
    return rows.length;
  });
}

// B269: a refund that names only its order or payment is about whoever that order was, and keeps the
// order's id, so it can be taken off the right sale. One that names no amount is all of it.
async function ofOrder(tx: Tx, ws: string, body: Body): Promise<Body> {
  if (body["event"] !== "Order Refunded" || body["type"] !== "track") return body;
  const [id, payment] = [orderId(body), body["properties"]?.["payment_id"]];
  const named = body["userId"] || body["anonymousId"] || body["context"]?.["traits"] || body["context"]?.["externalIds"];
  const silent = commerce(body["properties"] ?? {}).value === undefined;
  if ((named && id && !silent) || (!id && typeof payment !== "string")) return body;
  const [order] = await tx
    .select({ body: events.body, orderId: events.orderId })
    .from(events)
    .where(and(eq(events.workspaceId, ws), eq(events.name, "Order Completed"), id ? eq(events.orderId, id) : sql`${events.body}->'properties'->>'payment_id' = ${payment}`))
    .orderBy(sql`${events.profileId} is null`, asc(events.id))
    .limit(1);
  if (!order) return body;
  const o = order.body as Body;
  const { traits, externalIds } = (o["context"] ?? {}) as Body;
  const paid = commerce((o["properties"] ?? {}) as Record<string, unknown>);
  const all = silent && paid.value !== undefined ? { value: paid.value, ...(paid.currency && { currency: paid.currency }) } : {};
  const who = named ? {} : { ...(o["userId"] && { userId: o["userId"] }), ...(o["anonymousId"] && !o["context"]?.["ephemeral"] && { anonymousId: o["anonymousId"] }) };
  return { ...body, ...who, properties: { ...body["properties"], ...all, ...(order.orderId && { order_id: order.orderId }) }, context: { ...body["context"], ...(!named && traits && { traits }), ...(!named && externalIds && { externalIds }) } };
}

async function routeOne(deps: RouterDeps, tx: Tx, row: Row, source: { id: string; name: string; type: string; country: string | null; currency: string | null }, now: Date): Promise<void> {
  const body = await ofOrder(tx, row.workspaceId, row.body as Body);
  const v = deps.versions.at(row.workspaceId, row.receivedAt);
  // Queued before its person was erased: dropped and counted, as the collector does (B91).
  const ids = identifiersOf(body, identityRules(v?.config ?? EMPTY_CONFIG), source.country ?? undefined).map((i) => idHash(i.type, i.value));
  if ((await suppressed(tx, row.workspaceId, ids)).size) {
    await tx
      .insert(sourceDays)
      .values({ workspaceId: row.workspaceId, sourceId: row.sourceId, day: now.toISOString().slice(0, 10), suppressed: 1 })
      .onConflictDoUpdate({ target: [sourceDays.sourceId, sourceDays.day], set: { suppressed: sql`${sourceDays.suppressed} + 1` } });
    return;
  }
  const [ev] = await tx
    .insert(events)
    .values({
      workspaceId: row.workspaceId,
      sourceId: row.sourceId,
      eventId: row.eventId,
      receivedAt: row.receivedAt,
      type: String(body["type"]),
      name: body["type"] === "track" ? String(body["event"]) : null,
      anonymousId: body["anonymousId"] ?? null,
      userId: body["userId"] ?? null,
      ownOrigin: row.ownOrigin,
      orderId: orderId(body),
      ephemeral: body["context"]?.ephemeral === true,
      configVersion: v?.version ?? null,
      body,
    })
    .onConflictDoNothing()
    .returning({ id: events.id });
  // A repeat of an event id changes nothing, profiles included.
  if (!ev) return;
  const profile = await profileStep(tx, row.workspaceId, v?.config, body, source, row.eventId, row.receivedAt, ev.id);
  if (profile) await tx.update(events).set({ profileId: profile }).where(eq(events.id, ev.id));
  // A consent record only updates the profile.
  if (!v || body["type"] === "consent") return;

  const key = eventKey(body);
  const plan = v.config.plan[key];
  // B58: an event no browser collected goes by its profile's choices.
  const purposes = noBrowserConsent(body) ? await profilePurposes(tx, row.workspaceId, profile) : (body["context"].consent.purposes as string[]);
  const granted = new Set<string>(["necessary", ...purposes]);

  for (const [dest, d] of Object.entries(v.config.destinations)) {
    // Undefined when a plugin did not load (D30). Its events still route and wait at delivery.
    const module = deps.catalogue[d.module] as (typeof deps.catalogue)[string] | undefined;
    const routed = route(d, module, body);
    if ("skip" in routed) continue;
    const { rule } = routed;
    const path = rule.path ?? module?.defaultPath ?? "server";
    for (const p of path === "both" ? (["server", "browser"] as const) : [path]) {
      const base: NewDelivery = {
        workspaceId: row.workspaceId,
        eventRow: ev.id,
        eventId: row.eventId,
        destination: dest,
        path: p,
        status: "pending",
        configVersion: v.version,
        createdAt: now,
        updatedAt: now,
      };
      const missing = d.purposes.filter((x) => !granted.has(x));
      if (missing.length) {
        await insertSkip(tx, base, `consent not granted for ${missing.join(", ")}`);
        continue;
      }
      if (p === "browser" && source.type !== "browser") {
        await insertSkip(tx, base, "no browser for a server event");
        continue;
      }
      // The page checks the same condition, so a browser copy that fails it never fires (D21).
      if (p === "browser" && !sendable(rule, renamed(body, rule))) {
        await insertSkip(tx, base, "condition");
        continue;
      }
      if (p === "browser") {
        if (!(await insertActive(tx, base))) await insertSkip(tx, base, "duplicate");
        continue;
      }
      await routeServer(tx, base, source.name, plan, now);
    }
  }
}

// B27: with routeFrom, wait for that source's copy, else the first copy wins.
async function routeServer(tx: Tx, base: NewDelivery, sourceName: string, plan: { routeFrom?: string | undefined; wait?: string | undefined } | undefined, now: Date, retried = false): Promise<void> {
  const routeFrom = plan?.routeFrom;
  // Locked, so a runner mid-send finishes before the takeover rule reads the status.
  const [active] = await tx
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.workspaceId, base.workspaceId), eq(deliveries.eventId, base.eventId), eq(deliveries.destination, base.destination), eq(deliveries.path, "server"), ne(deliveries.status, "skipped")))
    .for("update");

  if (!active) {
    const wait = routeFrom && routeFrom !== sourceName;
    const ok = await insertActive(tx, {
      ...base,
      nextAt: wait ? new Date(now.getTime() + parseDuration(plan?.wait ?? DEFAULT_WAIT)) : now,
      waitingFor: wait ? routeFrom : null,
    });
    // Another router inserted the other copy first: apply the rule to it.
    if (!ok) {
      if (retried) await insertSkip(tx, base, "duplicate");
      else await routeServer(tx, base, sourceName, plan, now, true);
    }
    return;
  }
  // The copy we were waiting for arrived before the wait ran out: it takes over.
  if (routeFrom === sourceName && active.waitingFor === routeFrom && active.status === "pending") {
    await tx.update(deliveries).set({ status: "skipped", skipReason: "duplicate", waitingFor: null, nextAt: null, updatedAt: now }).where(eq(deliveries.id, active.id));
    await tx.insert(deliveries).values({ ...base, nextAt: now });
    return;
  }
  await insertSkip(tx, base, "duplicate");
}

async function insertActive(tx: Tx, d: NewDelivery): Promise<boolean> {
  const r = await tx.insert(deliveries).values(d).onConflictDoNothing().returning({ id: deliveries.id });
  return r.length > 0;
}

async function insertSkip(tx: Tx, d: NewDelivery, reason: string): Promise<void> {
  await tx.insert(deliveries).values({ ...d, status: "skipped", skipReason: reason, nextAt: null });
}
