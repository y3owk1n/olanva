import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { EMPTY_CONFIG, eventKey, identifiersOf, identityRules, renamed, route, sendable } from "@olanva/config";
import { parseDuration, type DestinationModule } from "@olanva/destinations";
import {
  asSystem,
  deliveries,
  events,
  idHash,
  ingestQueue,
  sourceDays,
  sources,
  suppressed,
  type Tx,
} from "@olanva/db";
import { commerce } from "@olanva/spec/standard";
import { keepVisits } from "@olanva/insights";
import { PAYMENT_KNOWN } from "@olanva/sources";
import { routeTogether, visitOf } from "./batch.js";
import type { Clock } from "./clock.js";
import { noBrowserConsent, profilePurposes, profileStep } from "./profile.js";
import type { VersionCache } from "./versions.js";

export type Body = Record<string, any>;
export type Row = typeof ingestQueue.$inferSelect;
export type RouterSource = { id: string; name: string; type: string; country: string | null; currency: string | null };
export type NewDelivery = typeof deliveries.$inferInsert;

const DEFAULT_WAIT = "10m";

// An order id is a string or a number in practice. Anything else is not searchable.
export function orderId(body: Body): string | null {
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

// How many workspaces one worker routes at once.
const LANES = 4;

// Takes queued events and records each one with its deliveries and skips (prd/architecture.md, Router
// order). Every workspace with some waiting gets a turn, so one with a long queue holds nobody up.
// limit: the most events of one workspace in a turn.
export async function routeBatch(deps: RouterDeps, limit = 1000): Promise<number> {
  const now = deps.now();
  const waiting = await withEvents(deps.db);
  let done = 0;
  const lane = async () => {
    for (let ws = waiting.shift(); ws; ws = waiting.shift()) done += await routeWorkspace(deps, ws, now, limit);
  };
  await Promise.all(Array.from({ length: Math.min(LANES, waiting.length) }, lane));
  return done;
}

// Each workspace that has queued events, without reading the queue itself.
async function withEvents(db: RouterDeps["db"]): Promise<string[]> {
  const r = await asSystem(db, (tx) =>
    tx.execute<{ ws: string }>(sql`
      with recursive w(ws) as (
        (select workspace_id from ingest_queue order by workspace_id limit 1)
        union all
        select (select q.workspace_id from ingest_queue q where q.workspace_id > w.ws order by q.workspace_id limit 1) from w where w.ws is not null)
      select ws from w where ws is not null`),
  );
  return r.rows.map((x) => x.ws);
}

async function routeWorkspace(deps: RouterDeps, ws: string, now: Date, limit: number): Promise<number> {
  return asSystem(deps.db, async (tx) => {
    // One router at a time per workspace, as two whose events share people would wait on each other.
    // An erasure takes the same lock (B91). Another worker has it: this one goes on to the next.
    const [lock] = (
      await tx.execute<{ got: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${`route:${ws}`}, 0)) as got`,
      )
    ).rows;
    if (!lock!.got) return 0;
    const rows = await tx
      .select()
      .from(ingestQueue)
      .where(
        and(eq(ingestQueue.workspaceId, ws), or(isNull(ingestQueue.lockedUntil), lt(ingestQueue.lockedUntil, now))),
      )
      .orderBy(asc(ingestQueue.id))
      .limit(limit);
    if (rows.length === 0) return 0;
    const srcRows = await tx
      .select({
        id: sources.id,
        name: sources.name,
        type: sources.type,
        country: sources.country,
        currency: sources.currency,
      })
      .from(sources)
      .where(inArray(sources.id, [...new Set(rows.map((r) => r.sourceId))]));
    const src = new Map(srcRows.map((s) => [s.id, s]));
    const parked: number[] = [];
    const alone = async (list: Row[]) => {
      for (const row of list) {
        try {
          await tx.transaction((sp) => routeOne(deps, sp, row, src.get(row.sourceId)!, now));
        } catch (err) {
          // Park a poison event for an hour instead of blocking the queue. After a day it goes. The raw
          // log has it, for a replay once whatever stopped it is mended.
          process.stderr.write(
            `routing event ${row.eventId} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
          );
          if (now.getTime() - row.receivedAt.getTime() < 86_400_000) parked.push(row.id);
          else process.stderr.write(`routing event ${row.eventId} given up after a day\n`);
        }
      }
    };
    const together = async (list: Row[]) => {
      if (!list.length) return;
      let left = list;
      try {
        left = await tx.transaction((sp) => routeTogether(deps, sp, ws, list, src, now));
      } catch (err) {
        // One of them can't be kept. Alone, each shows whether it is the one.
        process.stderr.write(
          `routing ${list.length} events together failed, so one at a time: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
      await alone(left);
    };
    // Who a refund is about is known once what came before it is routed, so it goes between.
    let run: Row[] = [];
    for (const row of rows) {
      if (!needsOrder(row.body as Body)) {
        run.push(row);
        continue;
      }
      await together(run);
      await alone([row]);
      run = [];
    }
    await together(run);
    if (parked.length)
      await tx
        .update(ingestQueue)
        .set({ lockedUntil: new Date(now.getTime() + 3_600_000) })
        .where(inArray(ingestQueue.id, parked));
    const away = new Set(parked);
    await tx.execute(
      sql`delete from ingest_queue where id = any(${sql.param(rows.filter((r) => !away.has(r.id)).map((r) => r.id))}::bigint[])`,
    );
    return rows.length;
  });
}

const isNamed = (body: Body) =>
  !!(body["userId"] || body["anonymousId"] || body["context"]?.["traits"] || body["context"]?.["externalIds"]);
// Whether an event is told by an order that came before it.
function needsOrder(body: Body): boolean {
  if (body["event"] !== "Order Refunded" || body["type"] !== "track") return false;
  const id = orderId(body);
  const silent = commerce(body["properties"] ?? {}).value === undefined;
  return !(isNamed(body) && id && !silent) && (!!id || typeof body["properties"]?.["payment_id"] === "string");
}

// B269: a refund that names only its order or payment is about whoever that order was, and keeps the
// order's id, so it can be taken off the right sale. One that names no amount is all of it.
async function ofOrder(tx: Tx, ws: string, body: Body): Promise<Body> {
  if (!needsOrder(body)) return body;
  const [id, payment] = [orderId(body), body["properties"]?.["payment_id"]];
  const named = isNamed(body);
  const silent = commerce(body["properties"] ?? {}).value === undefined;
  const paidBy = sql`${events.body}->'properties'->>'payment_id' = ${payment}`;
  // An app that names no order either may have said before which one the payment was for.
  const [known] = id
    ? []
    : await tx
        .select({ orderId: events.orderId })
        .from(events)
        .where(and(eq(events.workspaceId, ws), eq(events.name, PAYMENT_KNOWN), paidBy))
        .limit(1);
  const its = id ?? known?.orderId;
  const [order] = await tx
    .select({ body: events.body, orderId: events.orderId })
    .from(events)
    .where(and(eq(events.workspaceId, ws), eq(events.name, "Order Completed"), its ? eq(events.orderId, its) : paidBy))
    .orderBy(sql`${events.profileId} is null`, asc(events.receivedAt), asc(events.id))
    .limit(1);
  if (!order) return body;
  const o = order.body as Body;
  const { traits, externalIds } = (o["context"] ?? {}) as Body;
  const paid = commerce((o["properties"] ?? {}) as Record<string, unknown>);
  const all =
    silent && paid.value !== undefined ? { value: paid.value, ...(paid.currency && { currency: paid.currency }) } : {};
  const who = named
    ? {}
    : {
        ...(o["userId"] && { userId: o["userId"] }),
        ...(o["anonymousId"] && !o["context"]?.["ephemeral"] && { anonymousId: o["anonymousId"] }),
      };
  return {
    ...body,
    ...who,
    properties: { ...body["properties"], ...all, ...(order.orderId && { order_id: order.orderId }) },
    context: { ...body["context"], ...(!named && traits && { traits }), ...(!named && externalIds && { externalIds }) },
  };
}

// B375: one thing told of twice, such as a booking by the page it was made on and by the calendar app, is
// about one person. The page knows the visit and the app who it was, so each copy takes what the
// other has and it lacks. Nothing goes to or from a page whose visitor allowed no id.
async function ofCopy(tx: Tx, row: Row, body: Body): Promise<Body> {
  if (!["track", "identify"].includes(String(body["type"])) || body["context"]?.["ephemeral"] === true) return body;
  const copies = await tx
    .select({ body: events.body, ephemeral: events.ephemeral })
    .from(events)
    .where(
      and(eq(events.workspaceId, row.workspaceId), eq(events.eventId, row.eventId), ne(events.sourceId, row.sourceId)),
    )
    .limit(5);
  let out = body;
  for (const { body: b, ephemeral } of copies) {
    if (ephemeral) continue;
    const o = b as Body;
    const [mine, theirs] = [(out["context"] ?? {}) as Body, (o["context"] ?? {}) as Body];
    const traits = {
      ...Object.fromEntries(
        Object.entries({ ...theirs["traits"], ...o["traits"] }).filter(([k]) => k === "email" || k === "phone"),
      ),
      ...mine["traits"],
    };
    const externalIds = [
      ...(mine["externalIds"] ?? []),
      ...(theirs["externalIds"] ?? []).filter(
        (x: { type: string }) => !(mine["externalIds"] ?? []).some((y: { type: string }) => y.type === x.type),
      ),
    ];
    out = {
      ...out,
      ...(!out["userId"] && o["userId"] && { userId: o["userId"] }),
      ...(!out["anonymousId"] && o["anonymousId"] && { anonymousId: o["anonymousId"] }),
      context: { ...mine, ...(Object.keys(traits).length && { traits }), ...(externalIds.length && { externalIds }) },
    };
  }
  return out;
}

async function routeOne(deps: RouterDeps, tx: Tx, row: Row, source: RouterSource, now: Date): Promise<void> {
  const body = await ofCopy(tx, row, await ofOrder(tx, row.workspaceId, row.body as Body));
  const v = deps.versions.at(row.workspaceId, row.receivedAt);
  // Queued before its person was erased: dropped and counted, as the collector does (B91).
  const ids = identifiersOf(body, identityRules(v?.config ?? EMPTY_CONFIG), source.country ?? undefined).map((i) =>
    idHash(i.type, i.value),
  );
  if ((await suppressed(tx, row.workspaceId, ids)).size) {
    await tx
      .insert(sourceDays)
      .values({
        workspaceId: row.workspaceId,
        sourceId: row.sourceId,
        day: now.toISOString().slice(0, 10),
        suppressed: 1,
      })
      .onConflictDoUpdate({
        target: [sourceDays.sourceId, sourceDays.day],
        set: { suppressed: sql`${sourceDays.suppressed} + 1` },
      });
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
  await keepVisits(tx, row.workspaceId, visitOf(source, body, profile, row.receivedAt));
  // A consent record only updates the profile.
  if (!v || body["type"] === "consent") return;

  const key = eventKey(body);
  const plan = v.config.plan[key];
  // B58: an event no browser collected goes by its profile's choices.
  const purposes = noBrowserConsent(body)
    ? await profilePurposes(tx, row.workspaceId, profile)
    : (body["context"].consent.purposes as string[]);
  const granted = new Set<string>(["necessary", ...purposes]);

  for (const [dest, d] of Object.entries(v.config.destinations)) {
    // Undefined when a plugin did not load (D30). Its events still route and wait at delivery.
    const module = deps.catalogue[d.module] as (typeof deps.catalogue)[string] | undefined;
    const routed = route(d, module, body, source);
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
async function routeServer(
  tx: Tx,
  base: NewDelivery,
  sourceName: string,
  plan: { routeFrom?: string | undefined; wait?: string | undefined } | undefined,
  now: Date,
  retried = false,
): Promise<void> {
  const routeFrom = plan?.routeFrom;
  // Locked, so a runner mid-send finishes before the takeover rule reads the status.
  const [active] = await tx
    .select()
    .from(deliveries)
    .where(
      and(
        eq(deliveries.workspaceId, base.workspaceId),
        eq(deliveries.eventId, base.eventId),
        eq(deliveries.destination, base.destination),
        eq(deliveries.path, "server"),
        ne(deliveries.status, "skipped"),
      ),
    )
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
    await tx
      .update(deliveries)
      .set({ status: "skipped", skipReason: "duplicate", waitingFor: null, nextAt: null, updatedAt: now })
      .where(eq(deliveries.id, active.id));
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
