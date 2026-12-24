import { eventTime } from "@olanva/people";
import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Config } from "@olanva/config";
import {
  eventRows,
  place,
  profileRow,
  type ColType,
  type Columns,
  type DestinationModule,
  type Row,
  type SendContext,
  type TableRow,
  type Warehouse,
} from "@olanva/plugin-kit";
import {
  identifiers,
  inWorkspace,
  profileConsent,
  profiles,
  suppressed,
  traits,
  warehouseFiles,
  warehouseState,
  type Db,
} from "@olanva/db";
import type { RawLogLine } from "@olanva/spec";
import { allOf } from "./loop.js";
import { children } from "./rawlog.js";
import type { Clock } from "./routing/clock.js";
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
  socket?: SendContext["socket"];
};

const FILES_A_RUN = 50;
const PROFILES_A_BATCH = 1000;
const MAX_ATTEMPTS = 10;
const HOUR = 3_600_000;

type Report = {
  loaded: number;
  erased: number;
  blocked: number;
  noConsent: number;
  droppedRows: number;
  droppedValues: number;
};
type Target = {
  ws: string;
  name: string;
  module: DestinationModule<any>;
  w: Warehouse<any>;
  config: Config;
  purposes: string[];
};

// D34: each enabled warehouse of each workspace lists new raw log files, loads what is due, then
// writes changed profiles. One run per destination at a time, by a lease.
export async function runWarehouses(deps: WarehouseDeps): Promise<number> {
  await deps.versions.refresh();
  return allOf(deps.versions.workspaces(), (ws) => loadWorkspace(deps, ws));
}

export async function loadWorkspace(deps: WarehouseDeps, ws: string): Promise<number> {
  let files = 0;
  const config = deps.versions.latest(ws)?.config;
  if (!config) return 0;
  for (const [name, d] of Object.entries(config.destinations).sort(([a], [b]) => a.localeCompare(b))) {
    const module = deps.catalogue[d.module];
    if (!d.enabled || !module?.warehouse) continue;
    const t: Target = { ws, name, module, w: module.warehouse, config, purposes: d.purposes };
    if (!(await lease(deps, t))) continue;
    let error: string | null = null;
    try {
      const settings = await destinationSettings(deps, ws, module, d);
      const ctx: SendContext = {
        fetch: deps.fetch ?? fetch,
        ...(deps.socket && { socket: deps.socket }),
        now: deps.now,
      };
      await scan(deps, t);
      files += await loadFiles(deps, t, settings, ctx);
      await renew(deps, t);
      await writeProfiles(deps, t, settings, ctx);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    // A clean run clears the last error, so the console never shows a fixed problem.
    await inWorkspace(deps.db, ws, (tx) =>
      tx
        .update(warehouseState)
        .set({
          leaseUntil: null,
          lastError: error?.slice(0, 1000) ?? null,
          ...(error ? { lastErrorAt: deps.now() } : {}),
        })
        .where(and(eq(warehouseState.workspaceId, ws), eq(warehouseState.destination, name))),
    );
  }
  return files;
}

const where = (t: Target) => and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name));

// Starts a destination at the hour it is first seen. A warehouse wanting older hours loads them
// again (B106). A warehouse that bills each write runs at most every everyMs.
async function lease(deps: WarehouseDeps, t: Target): Promise<boolean> {
  return inWorkspace(deps.db, t.ws, async (tx) => {
    const hour = new Date(Math.floor(deps.now().getTime() / HOUR) * HOUR);
    await tx
      .insert(warehouseState)
      .values({ workspaceId: t.ws, destination: t.name, since: hour })
      .onConflictDoNothing();
    const due = t.w.everyMs
      ? sql`(${warehouseState.scannedThrough} is null or ${warehouseState.scannedThrough} <= ${new Date(deps.now().getTime() - t.w.everyMs)})`
      : sql`true`;
    const got = await tx
      .update(warehouseState)
      .set({ leaseUntil: sql`now() + interval '10 minutes'` })
      .where(and(where(t), due, sql`(${warehouseState.leaseUntil} is null or ${warehouseState.leaseUntil} < now())`))
      .returning({ ws: warehouseState.workspaceId });
    return got.length > 0;
  });
}

// Held while a run is still working, so no second run loads the same tables (D34).
async function renew(deps: WarehouseDeps, t: Target) {
  await inWorkspace(deps.db, t.ws, (tx) =>
    tx
      .update(warehouseState)
      .set({ leaseUntil: sql`now() + interval '10 minutes'` })
      .where(where(t)),
  );
}
// Lists raw log files from `since`, again from two hours before the last scan, as a file lands in
// its hour up to a flush after it ends.
async function scan(deps: WarehouseDeps, t: Target) {
  const [state] = await inWorkspace(deps.db, t.ws, (tx) =>
    tx
      .select()
      .from(warehouseState)
      .where(and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name))),
  );
  const now = deps.now();
  const from = new Date(Math.max(state!.since.getTime(), (state!.scannedThrough?.getTime() ?? 0) - 2 * HOUR));
  const found: { key: string; hour: Date }[] = [];
  for (const src of await children(deps.s3, deps.bucket, `raw/ws=${t.ws}/`)) {
    for (let day = Date.parse(from.toISOString().slice(0, 10)); day <= now.getTime(); day += 24 * HOUR) {
      let token: string | undefined;
      do {
        const page = await deps.s3.send(
          new ListObjectsV2Command({
            Bucket: deps.bucket,
            Prefix: `${src}dt=${new Date(day).toISOString().slice(0, 10)}/`,
            ...(token ? { ContinuationToken: token } : {}),
          }),
        );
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
        .values(
          found.map((f) => ({
            workspaceId: t.ws,
            destination: t.name,
            key: f.key,
            hour: f.hour,
            status: "queued" as const,
            nextAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing();
    await tx
      .update(warehouseState)
      .set({ scannedThrough: now })
      .where(and(eq(warehouseState.workspaceId, t.ws), eq(warehouseState.destination, t.name)));
  });
}

// The due files of a run, read and gated one by one, then written together: one write per table
// a run, as a cloud warehouse bills each.
async function loadFiles(deps: WarehouseDeps, t: Target, settings: unknown, ctx: SendContext): Promise<number> {
  const due = await inWorkspace(deps.db, t.ws, (tx) =>
    tx
      .select()
      .from(warehouseFiles)
      .where(
        and(
          eq(warehouseFiles.workspaceId, t.ws),
          eq(warehouseFiles.destination, t.name),
          eq(warehouseFiles.status, "queued"),
          lte(warehouseFiles.nextAt, deps.now()),
        ),
      )
      .orderBy(asc(warehouseFiles.key))
      .limit(FILES_A_RUN),
  );
  if (!due.length) return 0;
  const mark = (keys: string[], set: Partial<typeof warehouseFiles.$inferInsert>) =>
    inWorkspace(deps.db, t.ws, (tx) =>
      tx
        .update(warehouseFiles)
        .set({ ...set, updatedAt: deps.now() })
        .where(
          and(
            eq(warehouseFiles.workspaceId, t.ws),
            eq(warehouseFiles.destination, t.name),
            inArray(warehouseFiles.key, keys),
          ),
        ),
    );
  const reports = new Map<string, Report>();
  const rows: TableRow[] = [];
  const sum: Report = { loaded: 0, erased: 0, blocked: 0, noConsent: 0, droppedRows: 0, droppedValues: 0 };
  try {
    for (const f of due) {
      const r = await readFile(deps, t, f.key, rows);
      reports.set(f.key, r);
    }
    const tables = await t.w.columns(settings, ctx);
    await renew(deps, t);
    await write(t, rows, tables, false, settings, ctx, sum);
    await forgetErased(deps, t, rows, tables, settings, ctx);
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
    for (const f of due) {
      const attempts = f.attempts + 1;
      await mark([f.key], {
        status: attempts >= MAX_ATTEMPTS ? "failed" : "queued",
        attempts,
        error: message,
        nextAt: new Date(deps.now().getTime() + Math.min(2 ** attempts * 60_000, 6 * HOUR)),
      });
    }
    throw err;
  }
  for (const f of due) {
    const r = reports.get(f.key)!;
    // Dropped rows and values are a run's, counted on its first file.
    if (f === due[0]) Object.assign(r, { droppedRows: sum.droppedRows, droppedValues: sum.droppedValues });
    await mark([f.key], { status: "done", rows: r.loaded, report: r, error: null });
  }
  return due.length;
}

async function readFile(deps: WarehouseDeps, t: Target, key: string, rows: TableRow[]): Promise<Report> {
  const obj = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: key }));
  const lines = gunzipSync(Buffer.from(await obj.Body!.transformToByteArray()))
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as RawLogLine)
    .filter((l) => l.ws === t.ws);
  const report: Report = { loaded: 0, erased: 0, blocked: 0, noConsent: 0, droppedRows: 0, droppedValues: 0 };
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
      // The hash the raw log anchors the event by, so erasure finds exactly the person's rows (D12, B105).
      rows.push(
        ...eventRows(g.body, {
          id: g.line.id,
          source: g.line.src,
          receivedAt,
          at: eventTime(g.body, receivedAt),
          personKey: g.line.anchor.value,
        }),
      );
      report.loaded++;
    }
  });
  return report;
}

// A person erased while the run was writing: their rows go again, as the erasure's own delete may
// have come before the write (B105).
async function forgetErased(
  deps: WarehouseDeps,
  t: Target,
  rows: TableRow[],
  tables: Record<string, Columns>,
  settings: unknown,
  ctx: SendContext,
) {
  const keys = [...new Set(rows.map((r) => String(r.row["person_key"])))];
  if (!keys.length) return;
  const gone = [...(await inWorkspace(deps.db, t.ws, (tx) => suppressed(tx, t.ws, keys)))];
  if (!gone.length) return;
  for (const [table, cols] of Object.entries(tables))
    if ("person_key" in cols) await t.w.remove(table, "person_key", gone, settings, ctx);
}

// Creates and widens tables as the rows need, then writes each table's rows, once per id.
async function write(
  t: Target,
  rows: TableRow[],
  tables: Record<string, Columns>,
  upsert: boolean,
  settings: unknown,
  ctx: SendContext,
  report: Pick<Report, "droppedRows" | "droppedValues">,
) {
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
// time is taken. Paged by (updated_at, id) at the database's precision. As for events, a profile
// goes in only with each of the destination's purposes granted (B103).
async function writeProfiles(deps: WarehouseDeps, t: Target, settings: unknown, ctx: SendContext) {
  const [start] = (
    await inWorkspace(deps.db, t.ws, (tx) =>
      tx.execute<{ at: string }>(
        sql`select coalesce(profiles_at - interval '5 minutes', '-infinity')::text as at from ${warehouseState} where ${where(t)}`,
      ),
    )
  ).rows;
  let after = { at: start!.at, id: "00000000-0000-0000-0000-000000000000" };
  let tables: Record<string, Columns> | undefined;
  for (;;) {
    const batch = await inWorkspace(deps.db, t.ws, async (tx) => {
      const ps = await tx
        .select({
          id: profiles.id,
          mergedInto: profiles.mergedInto,
          createdAt: profiles.createdAt,
          updatedAt: profiles.updatedAt,
          at: sql<string>`${profiles.updatedAt}::text`,
        })
        .from(profiles)
        .where(
          and(
            eq(profiles.workspaceId, t.ws),
            sql`(${profiles.updatedAt}, ${profiles.id}) > (${after.at}::timestamptz, ${after.id}::uuid)`,
          ),
        )
        .orderBy(asc(profiles.updatedAt), asc(profiles.id))
        .limit(PROFILES_A_BATCH);
      if (!ps.length) return { ps, rows: [] as TableRow[] };
      const ids = ps.map((p) => p.id);
      const granted = new Map<string, number>();
      if (t.purposes.length)
        for (const r of await tx
          .select({ id: profileConsent.profileId })
          .from(profileConsent)
          .where(
            and(
              eq(profileConsent.workspaceId, t.ws),
              inArray(profileConsent.profileId, ids),
              inArray(profileConsent.purpose, t.purposes),
              eq(profileConsent.granted, true),
            ),
          ))
          granted.set(r.id, (granted.get(r.id) ?? 0) + 1);
      const idRows = await tx
        .select()
        .from(identifiers)
        .where(and(eq(identifiers.workspaceId, t.ws), inArray(identifiers.profileId, ids)));
      const traitRows = await tx
        .select()
        .from(traits)
        .where(and(eq(traits.workspaceId, t.ws), inArray(traits.profileId, ids)));
      const rows = ps
        // An absorbed profile has no consent of its own left, and its row only names the survivor.
        .filter((p) => p.mergedInto || (granted.get(p.id) ?? 0) === t.purposes.length)
        .map((p) =>
          profileRow({
            id: p.id,
            mergedInto: p.mergedInto,
            createdAt: p.createdAt,
            updatedAt: p.updatedAt,
            ids: idRows
              .filter((i) => i.profileId === p.id)
              .sort((a, b) => a.type.localeCompare(b.type) || a.value.localeCompare(b.value)),
            traits: Object.fromEntries(traitRows.filter((r) => r.profileId === p.id).map((r) => [r.name, r.value])),
          }),
        );
      return { ps, rows };
    });
    if (!batch.ps.length) return;
    tables ??= await t.w.columns(settings, ctx);
    if (batch.rows.length)
      await write(t, batch.rows, tables, true, settings, ctx, { droppedRows: 0, droppedValues: 0 });
    const last = batch.ps.at(-1)!;
    after = { at: last.at, id: last.id };
    await inWorkspace(deps.db, t.ws, (tx) =>
      tx
        .update(warehouseState)
        .set({ profilesAt: sql`${last.at}::timestamptz` })
        .where(where(t)),
    );
    if (batch.ps.length < PROFILES_A_BATCH) return;
    await renew(deps, t);
  }
}
