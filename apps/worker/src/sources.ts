import { and, eq, gte, inArray, isNull, lt, or, sql, sum } from "drizzle-orm";
import { decryptSecrets } from "@olanva/config";
import {
  adCosts,
  asSystem,
  connections,
  sourceDays,
  sourceRecords,
  sourceRejections,
  sources,
  sourceState,
  type Db,
  type Tx,
} from "@olanva/db";
import { connectorQueue } from "@olanva/ingest";
import { connectors } from "@olanva/catalogue";
import type { Cost, SourceEvent, SourceModule } from "@olanva/plugin-kit";

export type PullDeps = { db: Db; now: () => Date; secretKey: Buffer; fetch?: typeof fetch };

// Each pull source runs at most this often, and one worker at a time holds it for at most LEASE.
const EVERY = 5 * 60_000;
const LEASE = 15 * 60_000;
// Ad costs change slowly, and a read asks for a month of them.
const COSTS_EVERY = 60 * 60_000;
const DAY = 86_400_000;

type Source = typeof sources.$inferSelect;
type Pull = Extract<SourceModule<any>, { kind: "pull" }>;
type Costs = Extract<SourceModule<any>, { kind: "costs" }>;

// D27: pulls what changed in each pull source since its cursor. Returns how many sources ran.
export async function pullSources(deps: PullDeps): Promise<number> {
  const now = deps.now();
  const all = await asSystem(deps.db, (tx) =>
    tx
      .select()
      .from(sources)
      .where(and(eq(sources.type, "connector"), isNull(sources.removedAt), isNull(sources.pausedAt))),
  );
  let ran = 0;
  for (const source of all) {
    const module = connectors[source.module ?? ""];
    if (module?.kind !== "pull" && module?.kind !== "costs") continue;
    const every = module.kind === "costs" ? COSTS_EVERY : EVERY;
    const [claimed] = await asSystem(deps.db, async (tx) => {
      await tx
        .insert(sourceState)
        .values({ sourceId: source.id, workspaceId: source.workspaceId })
        .onConflictDoNothing();
      return tx
        .update(sourceState)
        .set({ lastRunAt: now, runningUntil: new Date(now.getTime() + LEASE) })
        .where(
          and(
            eq(sourceState.sourceId, source.id),
            or(isNull(sourceState.runningUntil), lt(sourceState.runningUntil, now)),
            or(isNull(sourceState.lastRunAt), lt(sourceState.lastRunAt, new Date(now.getTime() - every))),
          ),
        )
        .returning();
    });
    if (!claimed) continue;
    ran++;
    if (module.kind === "costs") await readCosts(deps, source, module);
    else await run(deps, source, module, claimed.cursor);
  }
  return ran;
}

// The line for what campaigns the platform no longer lists cost.
const PUT_AWAY = "put-away";

// B257: reads the last 30 days again each time, as platforms correct them, and 90 the first time.
async function readCosts(deps: PullDeps, source: Source, module: Costs): Promise<void> {
  const now = deps.now();
  const state = eq(sourceState.sourceId, source.id);
  const day = (ago: number) => new Date(now.getTime() - ago * DAY).toISOString().slice(0, 10);
  try {
    const conn = await connectionOf(deps, source);
    const [had] = await asSystem(deps.db, (tx) =>
      tx.select({ day: adCosts.day }).from(adCosts).where(eq(adCosts.sourceId, source.id)).limit(1),
    );
    const from = day(had ? 29 : 89);
    const rows = await module.costs({
      from,
      to: day(0),
      settings: module.settings.parse(source.settings),
      secrets: decryptSecrets(deps.secretKey, conn.secrets),
      now,
      fetch: deps.fetch ?? fetch,
    });
    await asSystem(deps.db, async (tx) => {
      const own = and(eq(adCosts.sourceId, source.id), gte(adCosts.day, from));
      const good = rows.filter((r) => r.day >= from && Number.isFinite(r.spend));
      const listed = good.filter((r) => !r.whole);
      // A campaign listed is written whole, as days are corrected. One no longer listed was put away or
      // deleted, and what it cost was still paid (B366).
      const ids = [...new Set(listed.map((r) => r.campaignId)), PUT_AWAY];
      await tx.delete(adCosts).where(and(own, inArray(adCosts.campaignId, ids)));
      const save = async (list: Cost[]) => {
        const values = list.map(({ whole: _, ...r }) => ({
          ...r,
          workspaceId: source.workspaceId,
          sourceId: source.id,
          platform: module.platform,
        }));
        for (let i = 0; i < values.length; i += 1000)
          await tx
            .insert(adCosts)
            .values(values.slice(i, i + 1000))
            .onConflictDoNothing();
      };
      await save(listed);
      const whole = good.filter((r) => r.whole);
      if (whole.length) {
        const had = new Map(
          (
            await tx
              .select({
                day: adCosts.day,
                spend: sum(adCosts.spend).mapWith(Number),
                clicks: sum(adCosts.clicks).mapWith(Number),
                impressions: sum(adCosts.impressions).mapWith(Number),
              })
              .from(adCosts)
              .where(own)
              .groupBy(adCosts.day)
          ).map((d) => [d.day, d]),
        );
        const rest = (all = 0, some = 0) => Math.max(0, all - some);
        await save(
          whole
            .map((w) => ({
              ...w,
              campaignId: PUT_AWAY,
              campaign: "Archived or deleted campaigns",
              spend: rest(w.spend, had.get(w.day)?.spend),
              clicks: rest(w.clicks, had.get(w.day)?.clicks),
              impressions: rest(w.impressions, had.get(w.day)?.impressions),
            }))
            .filter((r) => r.spend >= 0.01),
        );
      }
      await tx
        .update(sourceState)
        .set({ runningUntil: null, lastOkAt: now, lastError: null, lastErrorAt: null })
        .where(state);
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await asSystem(deps.db, (tx) =>
      tx
        .update(sourceState)
        .set({ runningUntil: null, lastError: message.slice(0, 1000), lastErrorAt: now })
        .where(state),
    );
  }
}

async function connectionOf(deps: PullDeps, source: Source) {
  const [conn] = source.connection
    ? await asSystem(deps.db, (tx) =>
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
  if (!conn) throw new Error(`the connection ${source.connection ?? ""} is gone. Connect the app again`);
  return conn;
}

async function run(deps: PullDeps, source: Source, module: Pull, cursor: unknown): Promise<void> {
  const now = deps.now();
  const state = eq(sourceState.sourceId, source.id);
  try {
    const conn = await connectionOf(deps, source);
    const queue = connectorQueue(deps.db, { now: deps.now });
    const pages = module.pull({
      cursor,
      start: source.createdAt,
      settings: module.settings.parse(source.settings),
      secrets: decryptSecrets(deps.secretKey, conn.secrets),
      now,
      fetch: deps.fetch ?? fetch,
    });
    for await (const page of pages) {
      const { events, seen } = await changedConsent(deps.db, source, page.events);
      await queue(
        source,
        events,
        async (tx, invalid, fresh) => {
          await tx
            .update(sourceState)
            .set({ cursor: page.cursor as object, lastOkAt: now, lastError: null, lastErrorAt: null })
            .where(state);
          for (const [record, consent] of seen) {
            await tx
              .insert(sourceRecords)
              .values({ workspaceId: source.workspaceId, sourceId: source.id, record, consent })
              .onConflictDoUpdate({ target: [sourceRecords.sourceId, sourceRecords.record], set: { consent } });
          }
          const rejected = [
            ...page.rejected,
            ...Array.from({ length: invalid }, () => ({
              reason: "the connector made an event that is not valid",
              sample: "",
            })),
          ];
          await count(tx, source, now, fresh + invalid, rejected);
        },
        page.account,
      );
    }
    // A run that read nothing new is still a good one: the app answered.
    await asSystem(deps.db, (tx) =>
      tx
        .update(sourceState)
        .set({ runningUntil: null, lastOkAt: now, lastError: null, lastErrorAt: null })
        .where(state),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await asSystem(deps.db, (tx) =>
      tx
        .update(sourceState)
        .set({ runningUntil: null, lastError: message.slice(0, 1000), lastErrorAt: now })
        .where(state),
    );
  }
}

// B59, D31: a record's consent field counts only when it changes. Seen for the first time, it is
// dated at the earliest it can have changed, so it never outdates a newer choice made elsewhere.
async function changedConsent(db: Db, source: Source, events: SourceEvent[]) {
  const records = [...new Set(events.filter((e) => e.record && e.consent?.length).map((e) => e.record!))];
  const seen = new Map<string, Record<string, boolean>>();
  if (records.length) {
    const rows = await asSystem(db, (tx) =>
      tx
        .select()
        .from(sourceRecords)
        .where(and(eq(sourceRecords.sourceId, source.id), inArray(sourceRecords.record, records))),
    );
    for (const r of rows) seen.set(r.record, r.consent as Record<string, boolean>);
  }
  const out = events.map((e) => {
    if (!e.record || !e.consent?.length) return e;
    const prev = seen.get(e.record) ?? {};
    const consent = e.consent
      .filter((x) => prev[x.purpose] !== x.granted)
      .map((x) => ({ ...x, at: x.purpose in prev ? x.at : (x.since ?? x.at) }));
    seen.set(e.record, { ...prev, ...Object.fromEntries(e.consent.map((x) => [x.purpose, x.granted])) });
    const { consent: _, ...rest } = e;
    return consent.length ? { ...rest, consent } : rest;
  });
  return { events: out, seen };
}

// B189, as the collector counts a webhook.
async function count(
  tx: Tx,
  source: Source,
  at: Date,
  received: number,
  rejected: { reason: string; sample: string }[],
) {
  // The last few minutes are read again each time, and a record refused then is refused once.
  let refused = 0;
  for (const r of rejected) {
    const sample = r.sample.slice(0, 2000) || null;
    const [had] = await tx
      .select({ sample: sourceRejections.sample })
      .from(sourceRejections)
      .where(and(eq(sourceRejections.sourceId, source.id), eq(sourceRejections.reason, r.reason)));
    if (sample && had?.sample === sample) continue;
    refused++;
    await tx
      .insert(sourceRejections)
      .values({
        workspaceId: source.workspaceId,
        sourceId: source.id,
        reason: r.reason,
        count: 1,
        lastSeenAt: at,
        sample,
      })
      .onConflictDoUpdate({
        target: [sourceRejections.sourceId, sourceRejections.reason],
        set: { count: sql`${sourceRejections.count} + 1`, lastSeenAt: at, sample: sql`excluded.sample` },
      });
  }
  if (received + refused === 0) return;
  await tx
    .insert(sourceDays)
    .values({
      workspaceId: source.workspaceId,
      sourceId: source.id,
      day: at.toISOString().slice(0, 10),
      received: received + refused,
      rejected: refused,
    })
    .onConflictDoUpdate({
      target: [sourceDays.sourceId, sourceDays.day],
      set: {
        received: sql`${sourceDays.received} + excluded.received`,
        rejected: sql`${sourceDays.rejected} + excluded.rejected`,
      },
    });
}
