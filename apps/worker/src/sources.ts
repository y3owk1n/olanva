import { allOf, eachOf } from "./loop.js";
import { and, eq, gte, inArray, isNull, lt, lte, max, or, sql, sum } from "drizzle-orm";
import { decryptSecrets } from "@olanva/config";
import {
  adCosts,
  adSplits,
  asSystem,
  sourceDays,
  sourceRecords,
  sourceRejections,
  sources,
  sourceState,
  type Db,
  type Tx,
  savedConnection,
} from "@olanva/db";
import { connectorQueue } from "@olanva/intake";
import { connectors } from "@olanva/catalogue";
import type { AdCost, Cost, SourceEvent, SourceModule } from "@olanva/plugin-kit";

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

// How many are read at once.
const LANES = 8;

type Due = { source: Source; module: Pull | Costs };
const everyOf = (module: Pull | Costs) => (module.kind === "costs" ? COSTS_EVERY : EVERY);

// Those whose time has come, the one that waited longest first.
async function due(deps: PullDeps): Promise<Due[]> {
  const now = deps.now().getTime();
  const all = await asSystem(deps.db, (tx) =>
    tx
      .select({ source: sources, ran: sourceState.lastRunAt, until: sourceState.runningUntil })
      .from(sources)
      .leftJoin(sourceState, eq(sourceState.sourceId, sources.id))
      .where(and(eq(sources.type, "connector"), isNull(sources.removedAt), isNull(sources.pausedAt)))
      .orderBy(sql`${sourceState.lastRunAt} nulls first`),
  );
  return all.flatMap(({ source, ran, until }) => {
    const module = connectors[source.module ?? ""];
    if (module?.kind !== "pull" && module?.kind !== "costs") return [];
    if ((until && until.getTime() >= now) || (ran && ran.getTime() >= now - everyOf(module))) return [];
    return [{ source, module }];
  });
}

// D27: pulls what changed in each pull source since its cursor. Returns how many sources ran.
export async function pullSources(deps: PullDeps): Promise<number> {
  return allOf(await due(deps), async (d) => ((await pull(deps, d)) ? 1 : 0), LANES);
}

// The same without end, as a first read can take many minutes.
export const startPulls = (deps: PullDeps, intervalMs = 5_000) =>
  eachOf(
    "source pulls",
    { lanes: LANES, intervalMs },
    async () => new Map((await due(deps)).map((d) => [d.source.id, d])),
    async (d) => void (await pull(deps, d)),
  );

// Whether it was this worker's to read.
async function pull(deps: PullDeps, { source, module }: Due): Promise<boolean> {
  const now = deps.now();
  const [claimed] = await asSystem(deps.db, async (tx) => {
    await tx.insert(sourceState).values({ sourceId: source.id, workspaceId: source.workspaceId }).onConflictDoNothing();
    return tx
      .update(sourceState)
      .set({ lastRunAt: now, runningUntil: new Date(now.getTime() + LEASE) })
      .where(
        and(
          eq(sourceState.sourceId, source.id),
          or(isNull(sourceState.runningUntil), lt(sourceState.runningUntil, now)),
          or(isNull(sourceState.lastRunAt), lt(sourceState.lastRunAt, new Date(now.getTime() - everyOf(module)))),
        ),
      )
      .returning();
  });
  if (!claimed) return false;
  if (module.kind === "costs") await readCosts(deps, source, module, claimed.lastOkAt);
  else await run(deps, source, module, claimed.cursor);
  return true;
}

// The line for what campaigns the platform no longer lists cost.
const PUT_AWAY = "put-away";

// B257: reads the last 30 days again each time, as platforms correct them, and 90 the first time. After a while
// unread it goes back 30 days from then, so no day between is missed.
async function readCosts(deps: PullDeps, source: Source, module: Costs, lastOk: Date | null): Promise<void> {
  const now = deps.now();
  const state = eq(sourceState.sourceId, source.id);
  const day = (ago: number) => new Date(now.getTime() - ago * DAY).toISOString().slice(0, 10);
  try {
    const conn = await connectionOf(deps, source);
    const [had] = await asSystem(deps.db, (tx) =>
      tx
        .select({ day: max(adCosts.day) })
        .from(adCosts)
        .where(eq(adCosts.sourceId, source.id)),
    );
    // The last day it has, or the last read that went well, as an account that spends nothing has no days.
    const until = had?.day && Math.max(Date.parse(had.day), lastOk?.getTime() ?? 0);
    const unread = until ? Math.floor(now.getTime() / DAY) - Math.floor(until / DAY) : 60;
    const from = day(Math.min(89, 29 + Math.max(0, unread)));
    const input = {
      settings: module.settings.parse(source.settings),
      secrets: decryptSecrets(deps.secretKey, conn.secrets),
      now,
      fetch: deps.fetch ?? fetch,
    };
    const rows = await module.costs({ ...input, from, to: day(0) });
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
    });
    if (module.adCosts)
      await readAds(deps, source, module.platform, (span) => module.adCosts!({ ...input, ...span }), lastOk);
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

// B382: the same by ad, which is far more to ask for. So a week at a time, oldest first, and one that stops
// halfway goes on from there. The month is read again once a day, and the last two days each time.
async function readAds(
  deps: PullDeps,
  source: Source,
  platform: string,
  read: (span: { from: string; to: string }) => Promise<AdCost[]>,
  lastOk: Date | null,
): Promise<void> {
  const today = Math.floor(deps.now().getTime() / DAY);
  const [had] = await asSystem(deps.db, (tx) =>
    tx
      .select({ day: max(adSplits.day) })
      .from(adSplits)
      .where(eq(adSplits.sourceId, source.id)),
  );
  const again = lastOk && Math.floor(lastOk.getTime() / DAY) === today ? 1 : 29;
  const reached = had?.day ? today - Date.parse(had.day) / DAY : 89;
  const iso = (d: number) => new Date(d * DAY).toISOString().slice(0, 10);
  for (let from = today - Math.min(89, Math.max(again, reached)); from <= today; from += 7) {
    const span = { from: iso(from), to: iso(Math.min(today, from + 6)) };
    let rows: AdCost[];
    try {
      rows = await read(span);
    } catch (err) {
      throw new Error(`What each campaign cost is up to date, but not each ad. ${(err as Error).message}`, {
        cause: err,
      });
    }
    const good = rows.filter((r) => r.day >= span.from && r.day <= span.to && Number.isFinite(r.spend) && r.spend > 0);
    const ids = [...new Set(good.map((r) => r.adId))];
    if (!ids.length) continue;
    await asSystem(deps.db, async (tx) => {
      await tx
        .delete(adSplits)
        .where(
          and(
            eq(adSplits.sourceId, source.id),
            gte(adSplits.day, span.from),
            lte(adSplits.day, span.to),
            sql`${adSplits.adId} = any(${sql.param(ids)}::text[])`,
          ),
        );
      for (let i = 0; i < good.length; i += 1000)
        await tx
          .insert(adSplits)
          .values(
            good
              .slice(i, i + 1000)
              .map((r) => ({ ...r, workspaceId: source.workspaceId, sourceId: source.id, platform })),
          )
          .onConflictDoNothing();
    });
  }
}

async function connectionOf(deps: PullDeps, source: Source) {
  const conn = await asSystem(deps.db, (tx) => savedConnection(tx, source.workspaceId, source.connection));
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
            .set({
              cursor: page.cursor as object,
              lastOkAt: now,
              lastError: null,
              lastErrorAt: null,
              // Held for as long as pages come, so nobody else starts on it.
              runningUntil: new Date(deps.now().getTime() + LEASE),
            })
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
