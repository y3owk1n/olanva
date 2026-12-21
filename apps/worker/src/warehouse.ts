import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { and, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { Config } from "@fluxwren/config";
import { eventRows, place, profileRow, type ColType, type Columns, type DestinationModule, type Row, type SendContext, type TableRow, type Warehouse } from "@fluxwren/destinations";
import { identifiers, inWorkspace, profileConsent, profiles, traits, warehouseFiles, warehouseState, type Db } from "@fluxwren/db";
import type { RawLogLine } from "@fluxwren/spec";
import { children } from "./rawlog.js";
import type { Clock } from "./routing/clock.js";
import { eventTime } from "./routing/enrich.js";
import { gate } from "./routing/gate.js";
import type { VersionCache } from "./routing/versions.js";
import { destinationSettings } from "./settings.js";

export type WarehouseDeps = {
  db: Db;
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  secretKey: Buffer;
  now: Clock;
  s3: S3Client;
  bucket: string;
  fetch?: typeof fetch;
};

const FILES_A_RUN = 50;
const PROFILES_A_BATCH = 1000;
const MAX_ATTEMPTS = 10;
const HOUR = 3_600_000;

type Report = { loaded: number; erased: number; blocked: number; noConsent: number; droppedRows: number; droppedValues: number };
type Target = { ws: string; name: string; module: DestinationModule<any>; w: Warehouse<any>; config: Config; purposes: string[] };

// D34: each enabled warehouse of each workspace lists new raw log files, loads what is due, then
// writes changed profiles. One run per destination at a time, by a lease.
export async function runWarehouses(deps: WarehouseDeps): Promise<number> {
  await deps.versions.refresh();
  let files = 0;
  for (const ws of deps.versions.workspaces()) {
    const config = deps.versions.latest(ws)!.config;
    for (const [name, d] of Object.entries(config.destinations).sort(([a], [b]) => a.localeCompare(b))) {
      const module = deps.catalogue[d.module];
      if (!d.enabled || !module?.warehouse) continue;
      const t: Target = { ws, name, module, w: module.warehouse, config, purposes: d.purposes };
      if (!(await lease(deps, t))) continue;
      let error: string | null = null;
      try {
        const settings = await destinationSettings(deps, ws, module, d);
        const ctx: SendContext = { fetch: deps.fetch ?? fetch, now: deps.now };
        await scan(deps, t);
        files += await loadFiles(deps, t, settings, ctx);
        await writeProfiles(deps, t, settings, ctx);
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      await inWorkspace(deps.db, ws, (tx) =>
        tx
          .update(warehouseState)
          .set({ leaseUntil: null, ...(error ? { lastError: error.slice(0, 1000), lastErrorAt: deps.now() } : {}) })
          .where(and(eq(warehouseState.workspaceId, ws), eq(warehouseState.destination, name))),
      );
    }
  }
  return files;
}

// Starts a destination at the hour it is first seen. A warehouse wanting older hours loads them again (B106).
async function lease(deps: WarehouseDeps, t: Target): Promise<boolean> {
  return inWorkspace(deps.db, t.ws, async (tx) => {
    const hour = new Date(Math.floor(deps.now().getTime() / HOUR) * HOUR);
    await tx.insert(warehouseState).values({ workspaceId: t.ws, destination: t.name, since: hour }).onConflictDoNothing();
    const got = await tx
      .update(warehouseState)
      .set({ leaseUntil: sql`now() + interval '10 minutes'` })
      .where(and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name), sql`(${warehouseState.leaseUntil} is null or ${warehouseState.leaseUntil} < now())`))
      .returning({ ws: warehouseState.workspaceId });
    return got.length > 0;
  });
}

// Lists raw log files from `since`, again from two hours before the last scan, as a file lands in
// its hour up to a flush after it ends.
async function scan(deps: WarehouseDeps, t: Target) {
  const [state] = await inWorkspace(deps.db, t.ws, (tx) => tx.select().from(warehouseState).where(and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name))));
  const now = deps.now();
  const from = new Date(Math.max(state!.since.getTime(), (state!.scannedThrough?.getTime() ?? 0) - 2 * HOUR));
  const found: { key: string; hour: Date }[] = [];
  for (const src of await children(deps.s3, deps.bucket, `raw/ws=${t.ws}/`)) {
    for (let day = Date.parse(from.toISOString().slice(0, 10)); day <= now.getTime(); day += 24 * HOUR) {
      let token: string | undefined;
      do {
        const page = await deps.s3.send(new ListObjectsV2Command({ Bucket: deps.bucket, Prefix: `${src}dt=${new Date(day).toISOString().slice(0, 10)}/`, ...(token ? { ContinuationToken: token } : {}) }));
        for (const o of page.Contents ?? []) {
          const m = /\/dt=(\d{4}-\d{2}-\d{2})\/hr=(\d{2})\//.exec(o.Key ?? "");
          const hour = m && new Date(`${m[1]}T${m[2]}:00:00Z`);
          if (hour && hour >= from) found.push({ key: o.Key!, hour });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    }
  }
  await inWorkspace(deps.db, t.ws, async (tx) => {
    if (found.length)
      await tx
        .insert(warehouseFiles)
        .values(found.map((f) => ({ workspaceId: t.ws, destination: t.name, key: f.key, hour: f.hour, status: "queued" as const, nextAt: now, updatedAt: now })))
        .onConflictDoNothing();
    await tx.update(warehouseState).set({ scannedThrough: now }).where(and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name)));
  });
}

async function loadFiles(deps: WarehouseDeps, t: Target, settings: unknown, ctx: SendContext): Promise<number> {
  const due = await inWorkspace(deps.db, t.ws, (tx) =>
    tx
      .select()
      .from(warehouseFiles)
      .where(and(eq(warehouseFiles.workspaceId, t.ws), eq(warehouseFiles.destination, t.name), eq(warehouseFiles.status, "queued"), lte(warehouseFiles.nextAt, deps.now())))
      .orderBy(asc(warehouseFiles.key))
      .limit(FILES_A_RUN),
  );
  if (!due.length) return 0;
  const tables = await t.w.columns(settings, ctx);
  for (const f of due) {
    const done = (set: Partial<typeof warehouseFiles.$inferInsert>) =>
      inWorkspace(deps.db, t.ws, (tx) => tx.update(warehouseFiles).set({ ...set, updatedAt: deps.now() }).where(and(eq(warehouseFiles.workspaceId, t.ws), eq(warehouseFiles.destination, t.name), eq(warehouseFiles.key, f.key))));
    try {
      const report = await loadFile(deps, t, f.key, tables, settings, ctx);
      await done({ status: "done", rows: report.loaded, report, error: null });
    } catch (err) {
      const attempts = f.attempts + 1;
      const message = err instanceof Error ? err.message : String(err);
      await done({ status: attempts >= MAX_ATTEMPTS ? "failed" : "queued", attempts, error: message.slice(0, 1000), nextAt: new Date(deps.now().getTime() + Math.min(2 ** attempts * 60_000, 6 * HOUR)) });
      throw err;
    }
  }
  return due.length;
}

async function loadFile(deps: WarehouseDeps, t: Target, key: string, tables: Record<string, Columns>, settings: unknown, ctx: SendContext): Promise<Report> {
  const obj = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: key }));
  const lines = gunzipSync(Buffer.from(await obj.Body!.transformToByteArray()))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as RawLogLine)
    .filter((l) => l.ws === t.ws);
  const report: Report = { loaded: 0, erased: 0, blocked: 0, noConsent: 0, droppedRows: 0, droppedValues: 0 };
  const rows: TableRow[] = [];
  // Read in a transaction, written after it, so no warehouse call holds Postgres.
  await inWorkspace(deps.db, t.ws, async (tx) => {
    for (const g of await gate(tx, t.ws, t.config, lines)) {
      if (g.verdict !== "pass") {
        report[g.verdict]++;
        continue;
      }
      if (t.purposes.some((p) => !g.granted.has(p))) {
        report.noConsent++;
        continue;
      }
      const receivedAt = new Date(g.line.rcv);
      rows.push(...eventRows(g.body, { id: g.line.id, source: g.line.src, receivedAt, at: eventTime(g.body, receivedAt), personKey: g.anchor }));
      report.loaded++;
    }
  });
  await write(t, rows, tables, false, settings, ctx, report);
  return report;
}

// Creates and widens tables as the rows need, then writes each table's rows, once per id.
async function write(t: Target, rows: TableRow[], tables: Record<string, Columns>, upsert: boolean, settings: unknown, ctx: SendContext, report: Pick<Report, "droppedRows" | "droppedValues">) {
  const plan = place(rows, tables);
  report.droppedRows += plan.dropped.rows;
  report.droppedValues += plan.dropped.values;
  for (const [table, cols] of plan.create) {
    await t.w.create(table, cols, settings, ctx);
    tables[table] = { ...cols };
  }
  for (const [table, cols] of plan.add) await t.w.add(table, cols, settings, ctx);
  for (const [table, list] of plan.rows) {
    const byId = new Map<string, Row>();
    for (const r of list) byId.set(String(r["id"]), r);
    const all = tables[table]!;
    const used = new Set([...byId.values()].flatMap((r) => Object.keys(r)));
    const cols = Object.fromEntries([...used].map((c) => [c, all[c] as ColType]));
    await t.w.write(table, cols, [...byId.values()], { upsert }, settings, ctx);
  }
}

// B104: profiles changed since the last run, five minutes back, as a change commits after its
// time is taken. A profile that denied one of the destination's purposes is left out.
async function writeProfiles(deps: WarehouseDeps, t: Target, settings: unknown, ctx: SendContext) {
  const [state] = await inWorkspace(deps.db, t.ws, (tx) => tx.select().from(warehouseState).where(and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name))));
  let after = state!.profilesAt ? new Date(state!.profilesAt.getTime() - 5 * 60_000) : new Date(0);
  let tables: Record<string, Columns> | undefined;
  for (;;) {
    const batch = await inWorkspace(deps.db, t.ws, async (tx) => {
      const ps = await tx
        .select()
        .from(profiles)
        .where(and(eq(profiles.workspaceId, t.ws), gt(profiles.updatedAt, after)))
        .orderBy(asc(profiles.updatedAt))
        .limit(PROFILES_A_BATCH);
      if (!ps.length) return { ps, rows: [] as TableRow[] };
      const ids = ps.map((p) => p.id);
      const denied = t.purposes.length
        ? new Set((await tx.select({ id: profileConsent.profileId }).from(profileConsent).where(and(eq(profileConsent.workspaceId, t.ws), inArray(profileConsent.profileId, ids), inArray(profileConsent.purpose, t.purposes), eq(profileConsent.granted, false)))).map((r) => r.id))
        : new Set<string>();
      const idRows = await tx.select().from(identifiers).where(and(eq(identifiers.workspaceId, t.ws), inArray(identifiers.profileId, ids)));
      const traitRows = await tx.select().from(traits).where(and(eq(traits.workspaceId, t.ws), inArray(traits.profileId, ids)));
      const rows = ps
        .filter((p) => !denied.has(p.id))
        .map((p) =>
          profileRow({
            id: p.id,
            mergedInto: p.mergedInto,
            createdAt: p.createdAt,
            updatedAt: p.updatedAt,
            ids: idRows.filter((i) => i.profileId === p.id).sort((a, b) => a.type.localeCompare(b.type) || a.value.localeCompare(b.value)),
            traits: Object.fromEntries(traitRows.filter((r) => r.profileId === p.id).map((r) => [r.name, r.value])),
          }),
        );
      return { ps, rows };
    });
    if (!batch.ps.length) return;
    tables ??= await t.w.columns(settings, ctx);
    await write(t, batch.rows, tables, true, settings, ctx, { droppedRows: 0, droppedValues: 0 });
    const last = batch.ps.at(-1)!.updatedAt;
    await inWorkspace(deps.db, t.ws, (tx) => tx.update(warehouseState).set({ profilesAt: last }).where(and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name))));
    if (batch.ps.length < PROFILES_A_BATCH) return;
    after = last;
  }
}
