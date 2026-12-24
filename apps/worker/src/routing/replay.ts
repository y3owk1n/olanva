import { eventTime } from "@olanva/people";
import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { and, asc, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { comesFrom, eventKey, ruleFor, type DestinationConfig } from "@olanva/config";
import { maxAge, type DestinationModule } from "@olanva/plugin-kit";
import { asSystem, deliveries, events, inWorkspace, replays, sources, type Db, type Tx } from "@olanva/db";
import type { RawLogLine } from "@olanva/spec";
import { children } from "../rawlog.js";
import type { Clock } from "./clock.js";
import { gate } from "./gate.js";
import type { VersionCache } from "./versions.js";

export type ReplayDeps = {
  db: Db;
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  now: Clock;
  s3?: S3Client;
  bucket?: string;
};

type Job = typeof replays.$inferSelect;
type Report = {
  resent: number;
  alreadySent: number;
  noConsent: number;
  notRouted: number;
  blocked: number;
  erased: number;
  tooOld: { count: number; eventIds: string[] };
  notConfigured: string[];
};

// How long one goes without getting anywhere before its worker is taken to have stopped.
const STILL = 5 * 60_000;
// Another worker has taken the replay over.
class Taken extends Error {}

// Runs the oldest replay waiting, or one whose worker stopped part way (B36). Returns how many it ran.
export async function runReplay(deps: ReplayDeps): Promise<number> {
  const job = await asSystem(deps.db, async (tx) => {
    const now = deps.now();
    // From before how far one got was kept. Nobody can say what it sent, so it isn't sent again unasked.
    await tx
      .update(replays)
      .set({
        status: "failed",
        report: { error: "Olanva restarted before it was done. Send them again" },
        finishedAt: now,
      })
      .where(and(eq(replays.status, "running"), isNull(replays.workedAt)));
    const [r] = await tx
      .select()
      .from(replays)
      .where(
        or(
          eq(replays.status, "queued"),
          and(eq(replays.status, "running"), lt(replays.workedAt, new Date(now.getTime() - STILL))),
        ),
      )
      .orderBy(asc(replays.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (r) await tx.update(replays).set({ status: "running", workedAt: now }).where(eq(replays.id, r.id));
    return r;
  });
  if (!job) return 0;
  const finish = (tx: Tx, status: "done" | "failed", report: Record<string, unknown>) =>
    tx
      .update(replays)
      .set({ status, report, finishedAt: deps.now() })
      .where(and(eq(replays.id, job.id), eq(replays.status, "running")));
  try {
    await deps.versions.refresh();
    if (job.mode === "dead") await dead(deps, job, (tx, report) => finish(tx, "done", report));
    else {
      const report = await range(deps, job);
      await asSystem(deps.db, (tx) => finish(tx, "done", report));
    }
  } catch (err) {
    if (err instanceof Taken) return 1;
    await asSystem(deps.db, (tx) => finish(tx, "failed", { error: err instanceof Error ? err.message : String(err) }));
  }
  return 1;
}

function context(deps: ReplayDeps, job: Job) {
  const v = deps.versions.latest(job.workspaceId);
  const report: Report = {
    resent: 0,
    alreadySent: 0,
    noConsent: 0,
    notRouted: 0,
    blocked: 0,
    erased: 0,
    tooOld: { count: 0, eventIds: [] },
    // What it came to before its worker stopped.
    ...(job.reached !== null && job.report),
    notConfigured: [],
  };
  const targets = new Map<string, { module: DestinationModule<any>; purposes: string[]; config: DestinationConfig }>();
  for (const name of job.destinations) {
    const d = v?.config.destinations[name];
    const module = d ? deps.catalogue[d.module] : undefined;
    if (!d || !d.enabled || !module?.server) report.notConfigured.push(name);
    else targets.set(name, { module, purposes: d.purposes, config: d });
  }
  const now = deps.now();
  // By when it happened, as delivery judges it.
  const tooOld = (receivedAt: Date, body: unknown, module: DestinationModule<any>, eventId: string) => {
    const at = Math.min(receivedAt.getTime(), eventTime(body as Record<string, unknown>, receivedAt).getTime());
    if (now.getTime() - at <= maxAge(module, body as Record<string, unknown>)) return false;
    report.tooOld.count++;
    if (report.tooOld.eventIds.length < 20) report.tooOld.eventIds.push(eventId);
    return true;
  };
  // Sent again under the published version, as if new.
  const reset = (tx: Tx, id: number) =>
    tx
      .update(deliveries)
      .set({
        status: "pending",
        attempts: 0,
        nextAt: now,
        firstAttemptAt: null,
        lastError: null,
        configVersion: v!.version,
        updatedAt: now,
      })
      .where(eq(deliveries.id, id));
  return { v, report, targets, now, tooOld, reset };
}

// done: called with what it came to as the last of it, so it is all kept or none is.
async function dead(deps: ReplayDeps, job: Job, done: (tx: Tx, report: Report) => Promise<unknown>): Promise<void> {
  const { report, targets, tooOld, reset } = context(deps, job);
  await inWorkspace(deps.db, job.workspaceId, async (tx) => {
    const rows = await tx
      .select({
        id: deliveries.id,
        eventId: deliveries.eventId,
        destination: deliveries.destination,
        receivedAt: events.receivedAt,
        body: events.body,
      })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventRow))
      .where(
        and(
          eq(deliveries.workspaceId, job.workspaceId),
          eq(deliveries.status, "dead"),
          eq(deliveries.path, "server"),
          inArray(deliveries.destination, [...targets.keys()]),
          job.from ? gte(events.receivedAt, job.from) : undefined,
          job.to ? lt(events.receivedAt, job.to) : undefined,
        ),
      )
      .for("update", { of: deliveries });
    for (const r of rows) {
      if (tooOld(r.receivedAt, r.body, targets.get(r.destination)!.module, r.eventId)) continue;
      await reset(tx, r.id);
      report.resent++;
    }
    await done(tx, report);
  });
}

async function range(deps: ReplayDeps, job: Job): Promise<Report> {
  const c = context(deps, job);
  const { v, report, targets, now, tooOld, reset } = c;
  if (targets.size === 0) return report;
  if (!deps.s3 || !deps.bucket) throw new Error("replay from the raw log needs S3");
  if (!job.from || !job.to) throw new Error("a range replay needs from and to");
  const from = job.from;
  const to = job.to;
  const names = new Map(
    (
      await inWorkspace(deps.db, job.workspaceId, (tx) =>
        tx
          .select({ id: sources.id, name: sources.name, type: sources.type })
          .from(sources)
          .where(eq(sources.workspaceId, job.workspaceId)),
      )
    ).map((s) => [s.id, s]),
  );
  let reached = job.reached;
  for (const key of await rawKeys(deps.s3, deps.bucket, job.workspaceId, from, to)) {
    if (reached !== null && key <= reached) continue;
    const obj = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: key }));
    const text = gunzipSync(Buffer.from(await obj.Body!.transformToByteArray())).toString("utf8");
    const lines = text
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as RawLogLine);
    await inWorkspace(deps.db, job.workspaceId, async (tx) => {
      // The lock an erasure and the router take, so nobody is erased between being checked here and
      // their event being put back (B91).
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`route:${job.workspaceId}`}, 0))`);
      const inRange = lines.filter(
        (line) => line.ws === job.workspaceId && new Date(line.rcv) >= from && new Date(line.rcv) < to,
      );
      for (const g of await gate(tx, job.workspaceId, v!.config, inRange)) {
        // An erased person's event is never sent again, sealed or not (B91, B93). An event the
        // current plan blocks stays unrouted. One it now passes is routed (B60).
        if (g.verdict !== "pass") {
          report[g.verdict]++;
          continue;
        }
        const { line, body, profile, granted } = g;
        const rcv = new Date(line.rcv);
        for (const [dest, t] of targets) {
          // Only events the destination's rules send on the server path (B36).
          const rule = ruleFor(t.config, eventKey(body));
          const came = names.get(line.src);
          if (
            !rule ||
            (came && !comesFrom(t.config, body, came)) ||
            (rule.path ?? t.module.defaultPath) === "browser"
          ) {
            report.notRouted++;
            continue;
          }
          if (t.purposes.some((p) => !granted.has(p))) {
            report.noConsent++;
            continue;
          }
          const [active] = await tx
            .select()
            .from(deliveries)
            .where(
              and(
                eq(deliveries.workspaceId, job.workspaceId),
                eq(deliveries.eventId, line.id),
                eq(deliveries.destination, dest),
                eq(deliveries.path, "server"),
                ne(deliveries.status, "skipped"),
              ),
            )
            .for("update");
          if (active?.status === "sent" && !job.force) {
            report.alreadySent++;
            continue;
          }
          if (tooOld(rcv, body, t.module, line.id)) continue;
          if (active) {
            await reset(tx, active.id);
          } else {
            const eventRow = await ensureEvent(tx, line, rcv, body, v!.version, profile);
            await tx.insert(deliveries).values({
              workspaceId: job.workspaceId,
              eventRow,
              eventId: line.id,
              destination: dest,
              path: "server",
              status: "pending",
              nextAt: now,
              configVersion: v!.version,
              createdAt: now,
              updatedAt: now,
            });
          }
          report.resent++;
        }
      }
      // Kept with what it sent, so one that goes on from here leaves out none and repeats none.
      const mine = await tx
        .update(replays)
        .set({ reached: key, report, workedAt: deps.now() })
        .where(and(eq(replays.id, job.id), reached === null ? isNull(replays.reached) : eq(replays.reached, reached)))
        .returning({ id: replays.id });
      if (!mine.length) throw new Taken();
    });
    reached = key;
  }
  return report;
}

// The event row, recreated from the raw log when it has aged out of Postgres.
async function ensureEvent(
  tx: Tx,
  line: RawLogLine,
  rcv: Date,
  body: Record<string, any>,
  version: number,
  profile: string | null,
): Promise<number> {
  const [made] = await tx
    .insert(events)
    .values({
      workspaceId: line.ws,
      sourceId: line.src,
      eventId: line.id,
      receivedAt: rcv,
      type: String(body["type"]),
      name: body["type"] === "track" ? String(body["event"]) : null,
      anonymousId: body["anonymousId"] ?? null,
      userId: body["userId"] ?? null,
      configVersion: version,
      body,
      profileId: profile,
    })
    .onConflictDoNothing()
    .returning({ id: events.id });
  if (made) return made.id;
  const [found] = await tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.workspaceId, line.ws), eq(events.sourceId, line.src), eq(events.eventId, line.id)));
  return found!.id;
}

// Raw log objects whose hour overlaps [from, to).
async function rawKeys(s3: S3Client, bucket: string, ws: string, from: Date, to: Date): Promise<string[]> {
  const out: string[] = [];
  const [first, last] = [from, to].map((d) => d.toISOString().slice(0, 10)) as [string, string];
  for (const src of await children(s3, bucket, `raw/ws=${ws}/`))
    for (const dt of await children(s3, bucket, src)) {
      const day = /\/dt=(\d{4}-\d{2}-\d{2})\/$/.exec(dt)?.[1];
      if (!day || day < first || day > last) continue;
      let token: string | undefined;
      do {
        const page = await s3.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: dt, ...(token ? { ContinuationToken: token } : {}) }),
        );
        for (const o of page.Contents ?? []) {
          const hour = /\/hr=(\d{2})\//.exec(o.Key ?? "")?.[1];
          if (!hour) continue;
          const start = new Date(`${day}T${hour}:00:00Z`).getTime();
          if (start + 3_600_000 > from.getTime() && start < to.getTime()) out.push(o.Key!);
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    }
  return out.sort();
}
