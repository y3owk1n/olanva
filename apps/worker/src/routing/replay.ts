import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { and, asc, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { check, eventKey, identifiersOf, identityRules, ruleFor, type DestinationConfig } from "@fluxwren/config";
import { maxAge, type DestinationModule } from "@fluxwren/destinations";
import { asSystem, deliveries, events, idHash, inWorkspace, replays, suppressed, type Db, type Tx } from "@fluxwren/db";
import type { RawLogLine } from "@fluxwren/spec";
import { openLines } from "../rawlog.js";
import type { Clock } from "./clock.js";
import { noBrowserConsent, profileOf, profilePurposes } from "./profile.js";
import type { VersionCache } from "./versions.js";
import { eventTime } from "./enrich.js";

export type ReplayDeps = {
  db: Db;
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  now: Clock;
  s3?: S3Client;
  bucket?: string;
};

type Job = typeof replays.$inferSelect;
type Report = { resent: number; alreadySent: number; noConsent: number; notRouted: number; blocked: number; erased: number; tooOld: { count: number; eventIds: string[] }; notConfigured: string[] };

// Runs the oldest queued replay (B36). Returns how many it ran.
export async function runReplay(deps: ReplayDeps): Promise<number> {
  const job = await asSystem(deps.db, async (tx) => {
    const [r] = await tx.select().from(replays).where(eq(replays.status, "queued")).orderBy(asc(replays.id)).limit(1).for("update", { skipLocked: true });
    if (r) await tx.update(replays).set({ status: "running" }).where(eq(replays.id, r.id));
    return r;
  });
  if (!job) return 0;
  let status: "done" | "failed" = "done";
  let report: unknown;
  try {
    await deps.versions.refresh();
    report = job.mode === "dead" ? await dead(deps, job) : await range(deps, job);
  } catch (err) {
    status = "failed";
    report = { error: err instanceof Error ? err.message : String(err) };
  }
  await asSystem(deps.db, (tx) => tx.update(replays).set({ status, report, finishedAt: deps.now() }).where(eq(replays.id, job.id)));
  return 1;
}

function context(deps: ReplayDeps, job: Job) {
  const v = deps.versions.latest(job.workspaceId);
  const report: Report = { resent: 0, alreadySent: 0, noConsent: 0, notRouted: 0, blocked: 0, erased: 0, tooOld: { count: 0, eventIds: [] }, notConfigured: [] };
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
    tx.update(deliveries).set({ status: "pending", attempts: 0, nextAt: now, firstAttemptAt: null, lastError: null, configVersion: v!.version, updatedAt: now }).where(eq(deliveries.id, id));
  return { v, report, targets, now, tooOld, reset };
}

async function dead(deps: ReplayDeps, job: Job): Promise<Report> {
  const { report, targets, tooOld, reset } = context(deps, job);
  if (targets.size === 0) return report;
  await inWorkspace(deps.db, job.workspaceId, async (tx) => {
    const rows = await tx
      .select({ id: deliveries.id, eventId: deliveries.eventId, destination: deliveries.destination, receivedAt: events.receivedAt, body: events.body })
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
  });
  return report;
}

async function range(deps: ReplayDeps, job: Job): Promise<Report> {
  const c = context(deps, job);
  const { v, report, targets, now, tooOld, reset } = c;
  if (targets.size === 0) return report;
  if (!deps.s3 || !deps.bucket) throw new Error("replay from the raw log needs S3");
  if (!job.from || !job.to) throw new Error("a range replay needs from and to");
  const from = job.from;
  const to = job.to;
  for (const key of await rawKeys(deps.s3, deps.bucket, job.workspaceId, from, to)) {
    const obj = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: key }));
    const text = gunzipSync(Buffer.from(await obj.Body!.transformToByteArray())).toString("utf8");
    const lines = text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as RawLogLine);
    await inWorkspace(deps.db, job.workspaceId, async (tx) => {
      const inRange = lines.filter((line) => line.ws === job.workspaceId && new Date(line.rcv) >= from && new Date(line.rcv) < to);
      const opened = await openLines(tx, job.workspaceId, inRange);
      const rules = identityRules(v!.config);
      const ids = new Map(opened.map((o) => [o.line.id, identifiersOf(o.event, rules, undefined).map((i) => idHash(i.type, i.value))]));
      const gone = await suppressed(tx, job.workspaceId, [...ids.values()].flat());
      for (const { line, event, erased } of opened) {
        // An erased person's event is never sent again, sealed or not (B91, B93).
        if (erased || ids.get(line.id)!.some((h) => gone.has(h))) {
          report.erased++;
          continue;
        }
        const rcv = new Date(line.rcv);
        const body = { ...event, messageId: line.id } as Record<string, any>;
        // An event the current plan blocks stays unrouted. One it now passes is routed (B60).
        if (check(v!.config.plan, body as { type: string }).action === "block") {
          report.blocked++;
          continue;
        }
        // B58: as the router does, an event no browser collected goes by its profile's choices.
        const profile = await profileOf(tx, job.workspaceId, v!.config, body, undefined);
        const purposes = noBrowserConsent(body) ? await profilePurposes(tx, job.workspaceId, profile) : (body["context"].consent.purposes as string[]);
        const granted = new Set(["necessary", ...purposes]);
        for (const [dest, t] of targets) {
          // Only events the destination's rules send on the server path (B36).
          const rule = ruleFor(t.config, eventKey(body));
          if (!rule || (rule.path ?? t.module.defaultPath) === "browser") {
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
            .where(and(eq(deliveries.workspaceId, job.workspaceId), eq(deliveries.eventId, line.id), eq(deliveries.destination, dest), eq(deliveries.path, "server"), ne(deliveries.status, "skipped")))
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
            await tx.insert(deliveries).values({ workspaceId: job.workspaceId, eventRow, eventId: line.id, destination: dest, path: "server", status: "pending", nextAt: now, configVersion: v!.version, createdAt: now, updatedAt: now });
          }
          report.resent++;
        }
      }
    });
  }
  return report;
}

// The event row, recreated from the raw log when it has aged out of Postgres.
async function ensureEvent(tx: Tx, line: RawLogLine, rcv: Date, body: Record<string, any>, version: number, profile: string | null): Promise<number> {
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
  const [found] = await tx.select({ id: events.id }).from(events).where(and(eq(events.workspaceId, line.ws), eq(events.sourceId, line.src), eq(events.eventId, line.id)));
  return found!.id;
}

// Raw log objects whose hour overlaps [from, to).
async function rawKeys(s3: S3Client, bucket: string, ws: string, from: Date, to: Date): Promise<string[]> {
  const out: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `raw/ws=${ws}/`, ...(token ? { ContinuationToken: token } : {}) }));
    for (const o of page.Contents ?? []) {
      const m = /\/dt=(\d{4}-\d{2}-\d{2})\/hr=(\d{2})\//.exec(o.Key ?? "");
      if (!m) continue;
      const start = new Date(`${m[1]}T${m[2]}:00:00Z`).getTime();
      if (start + 3_600_000 > from.getTime() && start < to.getTime()) out.push(o.Key!);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return out.sort();
}
