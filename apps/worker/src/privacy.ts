import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { decryptSecrets, EMPTY_CONFIG, normaliseId, type Config, type Id } from "@fluxwren/config";
import type { DestinationModule, Erasure } from "@fluxwren/destinations";
import {
  asSystem,
  auditLog,
  connections,
  deliveries,
  destinationValues,
  events,
  identifierKeys,
  identifiers,
  idHash,
  inWorkspace,
  privacyRequests,
  profileClickIds,
  profileConsent,
  profiles,
  refusedLinks,
  rollups,
  sourceRejections,
  suppressions,
  traits,
  violations,
  type Db,
  type Tx,
} from "@fluxwren/db";
import type { RawLogLine } from "@fluxwren/spec";
import { openLines } from "./rawlog.js";
import type { Clock } from "./routing/clock.js";
import type { VersionCache } from "./routing/versions.js";

export type PrivacyDeps = {
  db: Db;
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  secretKey: Buffer;
  now: Clock;
  fetch?: typeof fetch;
  s3?: S3Client;
  bucket?: string;
};

type Request = typeof privacyRequests.$inferSelect;
export type DestinationErasure = (Erasure & { destination: string; title: string }) | { destination: string; title: string; status: "not offered" };
const VENDOR_TIMEOUT_MS = 30_000;

// Runs the oldest queued request (B90, B94). Returns how many it ran.
export async function runPrivacy(deps: PrivacyDeps): Promise<number> {
  const [job] = await asSystem(deps.db, (tx) =>
    tx
      .update(privacyRequests)
      .set({ status: "running", updatedAt: deps.now() })
      .where(eq(privacyRequests.id, sql`(select id from privacy_requests where status = 'queued' order by created_at limit 1 for update skip locked)`))
      .returning(),
  );
  if (!job) return 0;
  try {
    const done = job.kind === "erase" ? await erase(deps, job) : await exportPerson(deps, job);
    await asSystem(deps.db, (tx) => tx.update(privacyRequests).set({ status: "done", ...done, updatedAt: deps.now() }).where(eq(privacyRequests.id, job.id)));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await asSystem(deps.db, (tx) =>
      tx
        .update(privacyRequests)
        // A failed erasure is asked again, so it too keeps no identifier.
        .set({ status: "failed", report: { error: message }, ...(job.kind === "erase" ? { value: null } : {}), updatedAt: deps.now() })
        .where(eq(privacyRequests.id, job.id)),
    );
  }
  return 1;
}

const config = (deps: PrivacyDeps, ws: string): Config => deps.versions.latest(ws)?.config ?? EMPTY_CONFIG;

// The asked identifier as the graph keeps it. A phone needs its country code, as no event says where.
function asked(job: Request): Id {
  const value = job.value ? normaliseId(job.type, job.value, undefined) : undefined;
  if (!value) throw new Error(job.type === "phone" ? "give the phone number with its country code, such as +44 20 7946 0000" : `${job.value ?? ""} is not a ${job.type}`);
  return { type: job.type, value };
}

// The person: every profile merged into the one the identifier belongs to, and all their identifiers.
async function person(tx: Tx, ws: string, id: Id): Promise<{ profiles: string[]; ids: Id[] }> {
  const [row] = await tx.select().from(identifiers).where(and(eq(identifiers.workspaceId, ws), eq(identifiers.type, id.type), eq(identifiers.value, id.value)));
  if (!row) return { profiles: [], ids: [id] };
  let root = row.profileId;
  for (let i = 0; i < 100; i++) {
    const [p] = await tx.select({ next: profiles.mergedInto }).from(profiles).where(eq(profiles.id, root));
    if (!p?.next) break;
    root = p.next;
  }
  const found = new Set([root]);
  for (let frontier = [root]; frontier.length; ) {
    const rows = await tx.select({ id: profiles.id }).from(profiles).where(and(eq(profiles.workspaceId, ws), inArray(profiles.mergedInto, frontier)));
    frontier = rows.map((r) => r.id).filter((x) => !found.has(x));
    for (const x of frontier) found.add(x);
  }
  const ids = await tx.select({ type: identifiers.type, value: identifiers.value }).from(identifiers).where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, [...found])));
  return { profiles: [root, ...[...found].filter((x) => x !== root)], ids: ids.some((x) => x.type === id.type && x.value === id.value) ? ids : [id, ...ids] };
}

// B90: suppress first, so nothing new arrives while the rest is deleted, then delete, then ask
// each destination. The request keeps no identifier in the clear once done.
async function erase(deps: PrivacyDeps, job: Request) {
  const ws = job.workspaceId;
  const id = asked(job);
  const who = await inWorkspace(deps.db, ws, (tx) => person(tx, ws, id));
  const hashes = who.ids.map((i) => idHash(i.type, i.value));
  await inWorkspace(deps.db, ws, (tx) =>
    tx
      .insert(suppressions)
      .values(who.ids.map((i, n) => ({ workspaceId: ws, hash: hashes[n]!, type: i.type, requestId: job.id })))
      .onConflictDoNothing(),
  );

  const keys = await inWorkspace(deps.db, ws, async (tx) => {
    const gone = await tx.delete(identifierKeys).where(and(eq(identifierKeys.workspaceId, ws), inArray(identifierKeys.hash, hashes))).returning({ id: identifierKeys.id });
    if (who.profiles.length) {
      const p = who.profiles;
      // Their deliveries go with them, pending ones included.
      await tx.delete(events).where(and(eq(events.workspaceId, ws), inArray(events.profileId, p)));
      await tx.delete(traits).where(and(eq(traits.workspaceId, ws), inArray(traits.profileId, p)));
      await tx.delete(profileConsent).where(and(eq(profileConsent.workspaceId, ws), inArray(profileConsent.profileId, p)));
      await tx.delete(profileClickIds).where(and(eq(profileClickIds.workspaceId, ws), inArray(profileClickIds.profileId, p)));
      await tx.delete(rollups).where(and(eq(rollups.workspaceId, ws), inArray(rollups.profileId, p)));
      await tx.delete(identifiers).where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, p)));
      await tx.delete(profiles).where(and(eq(profiles.workspaceId, ws), inArray(profiles.id, p)));
    }
    // Wherever else an identifier is kept in the clear.
    for (const i of who.ids) {
      await tx.delete(refusedLinks).where(and(eq(refusedLinks.workspaceId, ws), or(and(eq(refusedLinks.aType, i.type), eq(refusedLinks.aValue, i.value)), and(eq(refusedLinks.bType, i.type), eq(refusedLinks.bValue, i.value)))));
      if (i.type === "email") await tx.delete(destinationValues).where(and(eq(destinationValues.workspaceId, ws), eq(destinationValues.key, `contact:${i.value}`)));
      // Samples of rejected records and plan violations, matched by the value itself.
      if (i.value.length >= 5 && i.type !== "anonymous_id") {
        const like = `%${i.value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        await tx.update(sourceRejections).set({ sample: null }).where(and(eq(sourceRejections.workspaceId, ws), sql`${sourceRejections.sample} ilike ${like}`));
        await tx.update(violations).set({ sample: {} }).where(and(eq(violations.workspaceId, ws), sql`${violations.sample}::text ilike ${like}`));
      }
    }
    return gone.length;
  });

  const destinations = await askDestinations(deps, ws, who.ids);
  const report = { profile: who.profiles[0] ?? null, identifiers: who.ids.length, keysDeleted: keys, destinations };
  await inWorkspace(deps.db, ws, (tx) =>
    tx.insert(auditLog).values({ workspaceId: ws, actor: job.actor, action: "privacy.erased", target: job.id, at: deps.now(), detail: { profile: report.profile, identifiers: report.identifiers, keysDeleted: keys, destinations: destinations.map((d) => ({ destination: d.destination, status: d.status })) } }),
  );
  return { report, value: null };
}

// Every enabled destination in the published config, asked or marked not offered (B92).
async function askDestinations(deps: PrivacyDeps, ws: string, ids: Id[]): Promise<DestinationErasure[]> {
  const out: DestinationErasure[] = [];
  for (const [name, d] of Object.entries(config(deps, ws).destinations).sort(([a], [b]) => a.localeCompare(b))) {
    const module = deps.catalogue[d.module];
    if (!module || !d.enabled) continue;
    if (!module.erase) {
      out.push({ destination: name, title: module.title, status: "not offered" });
      continue;
    }
    let result: Erasure;
    try {
      const settings = await settingsOf(deps, ws, module, d);
      result = await module.erase(ids, settings, { fetch: deps.fetch ?? fetch, now: deps.now, signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS) });
    } catch (err) {
      result = { status: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    out.push({ destination: name, title: module.title, ...result });
  }
  return out;
}

async function settingsOf(deps: PrivacyDeps, ws: string, module: DestinationModule<any>, d: Config["destinations"][string]): Promise<unknown> {
  let secrets: Record<string, string> = {};
  if (d.connection) {
    const [conn] = await inWorkspace(deps.db, ws, (tx) => tx.select().from(connections).where(and(eq(connections.workspaceId, ws), eq(connections.name, d.connection!), isNull(connections.deletedAt))));
    if (!conn) throw new Error(`connection ${d.connection} is missing`);
    secrets = decryptSecrets(deps.secretKey, conn.secrets);
  }
  return module.settings.parse({ ...d.settings, ...secrets });
}

// B92: a deletion a vendor queued becomes confirmed or failed when it says so. Checked hourly.
export async function pollErasures(deps: PrivacyDeps): Promise<number> {
  const open = await asSystem(deps.db, (tx) =>
    tx
      .select()
      .from(privacyRequests)
      .where(and(eq(privacyRequests.kind, "erase"), eq(privacyRequests.status, "done"), sql`${privacyRequests.report}->'destinations' @> '[{"status":"requested"}]'`)),
  );
  for (const job of open) {
    const report = job.report as { destinations: DestinationErasure[] };
    const destinations: DestinationErasure[] = [];
    for (const d of report.destinations) {
      const conf = config(deps, job.workspaceId).destinations[d.destination];
      const module = conf ? deps.catalogue[conf.module] : undefined;
      if (d.status !== "requested" || !("ref" in d) || !d.ref || !module?.erasureStatus || !conf) {
        destinations.push(d);
        continue;
      }
      try {
        const settings = await settingsOf(deps, job.workspaceId, module, conf);
        destinations.push({ destination: d.destination, title: d.title, ...(await module.erasureStatus(d.ref, settings, { fetch: deps.fetch ?? fetch, now: deps.now, signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS) })) });
      } catch {
        destinations.push(d);
      }
    }
    await asSystem(deps.db, (tx) => tx.update(privacyRequests).set({ report: { ...report, destinations }, updatedAt: deps.now() }).where(eq(privacyRequests.id, job.id)));
  }
  return open.length;
}

// B94: everything held on the person, in one file the API hands over once.
async function exportPerson(deps: PrivacyDeps, job: Request) {
  const ws = job.workspaceId;
  const id = asked(job);
  const file = await inWorkspace(deps.db, ws, async (tx) => {
    const who = await person(tx, ws, id);
    const p = who.profiles.length ? who.profiles : ["00000000-0000-0000-0000-000000000000"];
    const sends = await tx
      .select({ eventId: events.eventId, event: events.name, type: events.type, destination: deliveries.destination, path: deliveries.path, status: deliveries.status, at: deliveries.updatedAt, payload: deliveries.payload })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventRow))
      .where(and(eq(events.workspaceId, ws), inArray(events.profileId, p)));
    const raw = await rawEvents(deps, tx, ws, who.ids);
    return {
      requested: { type: id.type, value: id.value, at: job.createdAt.toISOString() },
      profiles: who.profiles,
      identifiers: await tx.select({ type: identifiers.type, value: identifiers.value, firstSeen: identifiers.firstSeen, lastSeen: identifiers.lastSeen }).from(identifiers).where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, p))),
      traits: await tx.select({ name: traits.name, value: traits.value, source: traits.source, at: traits.at }).from(traits).where(and(eq(traits.workspaceId, ws), inArray(traits.profileId, p))),
      clickIds: await tx.select({ type: profileClickIds.type, value: profileClickIds.value, capturedAt: profileClickIds.capturedAt }).from(profileClickIds).where(and(eq(profileClickIds.workspaceId, ws), inArray(profileClickIds.profileId, p))),
      consent: await tx.select({ purpose: profileConsent.purpose, granted: profileConsent.granted, source: profileConsent.source, at: profileConsent.at }).from(profileConsent).where(and(eq(profileConsent.workspaceId, ws), inArray(profileConsent.profileId, p))),
      sends,
      events: raw,
    };
  });
  return { file, report: { profiles: file.profiles.length, identifiers: file.identifiers.length, sends: file.sends.length, events: file.events.length } };
}

// Every raw log line anchored on one of the person's identifiers: by hash from step 9, by value before.
async function rawEvents(deps: PrivacyDeps, tx: Tx, ws: string, ids: Id[]): Promise<Record<string, unknown>[]> {
  if (!deps.s3 || !deps.bucket) throw new Error("an export reads the raw log, which needs S3");
  const anchors = new Set(ids.flatMap((i) => [`${i.type}\n${idHash(i.type, i.value)}`, `${i.type}\n${i.value}`]));
  const out: Record<string, unknown>[] = [];
  let token: string | undefined;
  do {
    const list = await deps.s3.send(new ListObjectsV2Command({ Bucket: deps.bucket, Prefix: `raw/ws=${ws}/`, ...(token ? { ContinuationToken: token } : {}) }));
    for (const o of list.Contents ?? []) {
      const obj = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: o.Key! }));
      const lines = gunzipSync(Buffer.from(await obj.Body!.transformToByteArray()))
        .toString("utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as RawLogLine)
        .filter((l) => anchors.has(`${l.anchor.type}\n${l.anchor.value}`));
      for (const { line, event } of await openLines(tx, ws, lines)) out.push({ ...event, messageId: line.id, receivedAt: line.rcv });
    }
    token = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (token);
  return out;
}
