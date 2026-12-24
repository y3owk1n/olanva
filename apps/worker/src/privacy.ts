import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { EMPTY_CONFIG, normaliseId, type Config, type Id } from "@olanva/config";
import type { DestinationModule, ErasedId, Erasure, SendContext } from "@olanva/plugin-kit";
import {
  asSystem,
  auditLog,
  deliveries,
  audienceMembers,
  audienceSent,
  destinationValues,
  events,
  identifierKeys,
  identifiers,
  keptApart,
  idHash,
  inWorkspace,
  privacyRequests,
  profileClickIds,
  profileConsent,
  profiles,
  refusedLinks,
  rollups,
  sourceRejections,
  sourceRecords,
  suppressions,
  traits,
  violations,
  visits,
  leadMarks,
  type Db,
  type Tx,
} from "@olanva/db";
import type { RawLogLine } from "@olanva/spec";
import { allOf } from "./loop.js";
import { openLines } from "./rawlog.js";
import { destinationSettings } from "./settings.js";
import type { Clock } from "./routing/clock.js";
import type { VersionCache } from "./routing/versions.js";

export type PrivacyDeps = {
  db: Db;
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  secretKey: Buffer;
  now: Clock;
  fetch?: typeof fetch;
  socket?: SendContext["socket"];
  s3?: S3Client;
  bucket?: string;
};

type Request = typeof privacyRequests.$inferSelect;
export type DestinationErasure =
  | (Erasure & { destination: string; title: string })
  | { destination: string; title: string; status: "not offered" };
const VENDOR_TIMEOUT_MS = 30_000;
// Raw log files an export reads at once.
const AT_ONCE = 16;

// Runs the oldest queued request (B90, B94), of one kind when told which. Returns how many it ran.
export async function runPrivacy(deps: PrivacyDeps, kind?: Request["kind"]): Promise<number> {
  const [job] = await asSystem(deps.db, (tx) =>
    tx
      .update(privacyRequests)
      .set({ status: "running", updatedAt: deps.now() })
      // A request a stopped worker left running is taken again after 15 minutes. Each step is
      // safe to repeat.
      .where(
        eq(
          privacyRequests.id,
          sql`(select id from privacy_requests where (status = 'queued' or (status = 'running' and updated_at < now() - interval '15 minutes')) and kind = coalesce(${kind ?? null}, kind) order by created_at limit 1 for update skip locked)`,
        ),
      )
      .returning(),
  );
  if (!job) return 0;
  try {
    const done = job.kind === "erase" ? await erase(deps, job) : await exportPerson(deps, job);
    await asSystem(deps.db, (tx) =>
      tx
        .update(privacyRequests)
        .set({ status: "done", ...done, updatedAt: deps.now() })
        .where(eq(privacyRequests.id, job.id)),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await asSystem(deps.db, (tx) =>
      tx
        .update(privacyRequests)
        // Asked again if wanted, so a failed request keeps no identifier.
        .set({ status: "failed", report: { error: message }, value: null, updatedAt: deps.now() })
        .where(eq(privacyRequests.id, job.id)),
    );
  }
  return 1;
}

const config = (deps: PrivacyDeps, ws: string): Config => deps.versions.latest(ws)?.config ?? EMPTY_CONFIG;

// The asked identifier as the graph keeps it. A phone needs its country code, as no event says where.
function asked(job: Request): Id {
  const value = job.value ? normaliseId(job.type, job.value, undefined) : undefined;
  if (!value)
    throw new Error(
      job.type === "phone"
        ? "give the phone number with its country code, such as +44 20 7946 0000"
        : `${job.value ?? ""} is not a ${job.type}`,
    );
  return { type: job.type, value };
}

// The person: every profile merged into the one the identifier belongs to, and all their identifiers.
async function person(tx: Tx, ws: string, id: Id): Promise<{ profiles: string[]; ids: Id[] }> {
  const [row] = await tx
    .select()
    .from(identifiers)
    .where(and(eq(identifiers.workspaceId, ws), eq(identifiers.type, id.type), eq(identifiers.value, id.value)));
  if (!row) return { profiles: [], ids: [id] };
  let root = row.profileId;
  for (let i = 0; i < 100; i++) {
    const [p] = await tx.select({ next: profiles.mergedInto }).from(profiles).where(eq(profiles.id, root));
    if (!p?.next) break;
    root = p.next;
  }
  const found = new Set([root]);
  for (let frontier = [root]; frontier.length;) {
    const rows = await tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.workspaceId, ws), inArray(profiles.mergedInto, frontier)));
    frontier = rows.map((r) => r.id).filter((x) => !found.has(x));
    for (const x of frontier) found.add(x);
  }
  const ids = await tx
    .select({ type: identifiers.type, value: identifiers.value })
    .from(identifiers)
    .where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, [...found])));
  return {
    profiles: [root, ...[...found].filter((x) => x !== root)],
    ids: ids.some((x) => x.type === id.type && x.value === id.value) ? ids : [id, ...ids],
  };
}

// B90: suppress first, so nothing new arrives while the rest is deleted, then delete, then ask
// each destination. The request keeps no identifier in the clear once done.
async function erase(deps: PrivacyDeps, job: Request) {
  const ws = job.workspaceId;
  const id = asked(job);
  // One transaction holding the router's lock, so nothing links to the person meanwhile. The
  // collector checks suppressions as it queues, and the router drops what slipped in.
  const once = () =>
    inWorkspace(deps.db, ws, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`route:${ws}`}, 0))`);
      const who = await person(tx, ws, id);
      // Held, so none of theirs starts to be sent. One already on its way has to arrive first, or a
      // tool would get it after it was asked to delete them.
      const theirs = await tx
        .select({ leased: deliveries.leasedUntil })
        .from(deliveries)
        .innerJoin(events, eq(events.id, deliveries.eventRow))
        .where(and(eq(events.workspaceId, ws), theirEvents(who)))
        .for("update", { of: deliveries });
      if (theirs.some((d) => d.leased && d.leased > deps.now())) return undefined;
      const hashes = who.ids.map((i) => idHash(i.type, i.value));
      await tx
        .insert(suppressions)
        .values(who.ids.map((i, n) => ({ workspaceId: ws, hash: hashes[n]!, type: i.type, requestId: job.id })))
        .onConflictDoNothing();
      const gone = await tx
        .delete(identifierKeys)
        .where(and(eq(identifierKeys.workspaceId, ws), inArray(identifierKeys.hash, hashes)))
        .returning({ id: identifierKeys.id });
      // Their events. Deliveries go with them, pending ones included.
      await tx.delete(events).where(and(eq(events.workspaceId, ws), theirEvents(who)));
      if (who.profiles.length) {
        const p = who.profiles;
        await tx.delete(traits).where(and(eq(traits.workspaceId, ws), inArray(traits.profileId, p)));
        await tx
          .delete(profileConsent)
          .where(and(eq(profileConsent.workspaceId, ws), inArray(profileConsent.profileId, p)));
        await tx
          .delete(profileClickIds)
          .where(and(eq(profileClickIds.workspaceId, ws), inArray(profileClickIds.profileId, p)));
        await tx.delete(rollups).where(and(eq(rollups.workspaceId, ws), inArray(rollups.profileId, p)));
        // The hashes each vendor holds stay in audience_sent until the next sync removes them (B116).
        await tx
          .delete(audienceMembers)
          .where(and(eq(audienceMembers.workspaceId, ws), inArray(audienceMembers.profileId, p)));
        // An engagement tool's ledger holds the person's own email or phone. The tool is asked to
        // delete them below, so nothing of them stays here (D29).
        const plain = Object.entries(config(deps, ws).destinations)
          .filter(([, d]) => deps.catalogue[d.module]?.audience?.plain)
          .map(([n]) => n);
        if (plain.length)
          await tx
            .delete(audienceSent)
            .where(
              and(
                eq(audienceSent.workspaceId, ws),
                inArray(audienceSent.profileId, p),
                inArray(audienceSent.destination, plain),
              ),
            );
        await tx.delete(identifiers).where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, p)));
        await tx
          .delete(keptApart)
          .where(and(eq(keptApart.workspaceId, ws), or(inArray(keptApart.a, p), inArray(keptApart.b, p))));
        await tx.delete(profiles).where(and(eq(profiles.workspaceId, ws), inArray(profiles.id, p)));
      }
      await tx
        .delete(visits)
        .where(
          and(
            eq(visits.workspaceId, ws),
            inArray(visits.person, [
              ...who.profiles,
              ...who.ids.filter((i) => i.type === "anonymous_id").map((i) => i.value),
            ]),
          ),
        );
      await tx
        .delete(leadMarks)
        .where(
          and(
            eq(leadMarks.workspaceId, ws),
            inArray(leadMarks.person, [
              ...who.profiles,
              ...who.ids.filter((i) => i.type === "anonymous_id").map((i) => i.value),
            ]),
          ),
        );
      // Wherever else an identifier is kept in the clear.
      for (const i of who.ids) {
        await tx
          .delete(refusedLinks)
          .where(
            and(
              eq(refusedLinks.workspaceId, ws),
              or(
                and(eq(refusedLinks.aType, i.type), eq(refusedLinks.aValue, i.value)),
                and(eq(refusedLinks.bType, i.type), eq(refusedLinks.bValue, i.value)),
              ),
            ),
          );
        if (i.type === "email")
          await tx
            .delete(destinationValues)
            .where(and(eq(destinationValues.workspaceId, ws), eq(destinationValues.key, `contact:${i.value}`)));
        // A CRM record's last consent, named by the CRM's own id, such as contact:801.
        if (!["anonymous_id", "user_id", "email", "phone"].includes(i.type))
          await tx
            .delete(sourceRecords)
            .where(
              and(eq(sourceRecords.workspaceId, ws), sql`split_part(${sourceRecords.record}, ':', 2) = ${i.value}`),
            );
        // Samples of rejected records and plan violations, matched by the value itself. A chance
        // match only loses someone else's sample.
        if (i.value.length >= 3) {
          const like = `%${i.value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
          await tx
            .update(sourceRejections)
            .set({ sample: null })
            .where(and(eq(sourceRejections.workspaceId, ws), sql`${sourceRejections.sample} ilike ${like}`));
          await tx
            .update(violations)
            .set({ sample: {} })
            .where(and(eq(violations.workspaceId, ws), sql`${violations.sample}::text ilike ${like}`));
        }
      }
      return { who, keys: gone.length };
    });
  let done = await once();
  while (!done) {
    await new Promise((r) => setTimeout(r, 500));
    done = await once();
  }
  const { who, keys } = done;

  const destinations = await askDestinations(deps, ws, who);
  // The profiles, by id only, so a warehouse whose erasure failed can be asked again.
  const report = {
    profile: who.profiles[0] ?? null,
    profiles: who.profiles,
    identifiers: who.ids.length,
    keysDeleted: keys,
    destinations,
  };
  await inWorkspace(deps.db, ws, (tx) =>
    tx.insert(auditLog).values({
      workspaceId: ws,
      actor: job.actor,
      action: "privacy.erased",
      target: job.id,
      at: deps.now(),
      detail: {
        profile: report.profile,
        identifiers: report.identifiers,
        keysDeleted: keys,
        destinations: destinations.map((d) => ({ destination: d.destination, status: d.status })),
      },
    }),
  );
  return { report, value: null };
}

// Every enabled destination in the published config, asked or marked not offered (B92).
async function askDestinations(
  deps: PrivacyDeps,
  ws: string,
  who: { ids: Id[]; profiles: string[] },
): Promise<DestinationErasure[]> {
  const out: DestinationErasure[] = [];
  // Each identifier with its hash, as a warehouse row keeps it (B105), and the person's profiles.
  const ids: ErasedId[] = [
    ...who.ids.map((i) => ({ ...i, key: idHash(i.type, i.value) })),
    ...who.profiles.map((p) => ({ type: "profile", value: p, key: p })),
  ];
  for (const [name, d] of Object.entries(config(deps, ws).destinations).sort(([a], [b]) => a.localeCompare(b))) {
    const module = deps.catalogue[d.module];
    // A destination turned off may still hold what it was sent, so it is asked too.
    // Its plugin is stopped, so it can't be asked, and the report says so (B242).
    if (!module) {
      out.push({
        destination: name,
        title: name,
        status: "failed",
        message: "its plugin is stopped, so ask the tool itself to delete them",
      });
      continue;
    }
    // Its lists hold the person's hashes until the next sync removes them (B116). A module that
    // deletes people itself is asked instead, below.
    if (module.audience && !module.erase) {
      out.push({
        destination: name,
        title: module.title,
        status: "requested",
        message: "removed from its audiences at the next sync, within 15 minutes",
      });
      continue;
    }
    if (!module.erase) {
      out.push({ destination: name, title: module.title, status: "not offered" });
      continue;
    }
    let result: Erasure;
    try {
      const settings = await destinationSettings(deps, ws, module, d);
      result = await module.erase(ids, settings, {
        fetch: deps.fetch ?? fetch,
        ...(deps.socket && { socket: deps.socket }),
        now: deps.now,
        signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
      });
    } catch (err) {
      result = { status: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    out.push({ destination: name, title: module.title, ...result });
  }
  return out;
}

// B92: a deletion a vendor queued becomes confirmed or failed when it says so. Checked hourly.
export async function pollErasures(deps: PrivacyDeps): Promise<number> {
  const open = await asSystem(deps.db, (tx) =>
    tx
      .select()
      .from(privacyRequests)
      .where(
        and(
          eq(privacyRequests.kind, "erase"),
          eq(privacyRequests.status, "done"),
          sql`(${privacyRequests.report}->'destinations' @> '[{"status":"requested"}]' or ${privacyRequests.report}->'destinations' @> '[{"status":"failed"}]')`,
        ),
      ),
  );
  for (const job of open) {
    const report = job.report as { profiles?: string[]; destinations: DestinationErasure[] };
    const destinations: DestinationErasure[] = [];
    for (const d of report.destinations) {
      const conf = config(deps, job.workspaceId).destinations[d.destination];
      const module = conf ? deps.catalogue[conf.module] : undefined;
      // A warehouse needs only the hashes the suppression kept and the profile ids, so a failed
      // one is asked again (B105). A vendor needs the identifiers themselves, which are gone.
      if (d.status === "failed" && module?.warehouse && module.erase && conf) {
        try {
          const kept = await asSystem(deps.db, (tx) =>
            tx
              .select({ type: suppressions.type, hash: suppressions.hash })
              .from(suppressions)
              .where(eq(suppressions.requestId, job.id)),
          );
          const ids: ErasedId[] = [
            ...kept.map((k) => ({ type: k.type, value: "", key: k.hash })),
            ...(report.profiles ?? []).map((p) => ({ type: "profile", value: p, key: p })),
          ];
          const settings = await destinationSettings(deps, job.workspaceId, module, conf);
          destinations.push({
            destination: d.destination,
            title: d.title,
            ...(await module.erase(ids, settings, {
              fetch: deps.fetch ?? fetch,
              ...(deps.socket && { socket: deps.socket }),
              now: deps.now,
              signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
            })),
          });
        } catch (err) {
          destinations.push({ ...d, message: err instanceof Error ? err.message : String(err) });
        }
        continue;
      }
      // Confirmed once no list of the destination holds the person's hashes, which is at once for someone nobody knew.
      if (
        d.status === "requested" &&
        module?.audience &&
        report.profiles &&
        (report.profiles.length || !module.erase)
      ) {
        const [held] = await asSystem(deps.db, (tx) =>
          tx
            .select({ n: sql<number>`count(*)::int` })
            .from(audienceSent)
            .where(
              and(
                eq(audienceSent.workspaceId, job.workspaceId),
                eq(audienceSent.destination, d.destination),
                inArray(audienceSent.profileId, report.profiles!),
              ),
            ),
        );
        destinations.push(
          held!.n
            ? d
            : {
                destination: d.destination,
                title: d.title,
                status: "confirmed",
                message: "removed from its audiences",
              },
        );
        continue;
      }
      if (d.status !== "requested" || !("ref" in d) || !d.ref || !module?.erasureStatus || !conf) {
        destinations.push(d);
        continue;
      }
      try {
        const settings = await destinationSettings(deps, job.workspaceId, module, conf);
        destinations.push({
          destination: d.destination,
          title: d.title,
          ...(await module.erasureStatus(d.ref, settings, {
            fetch: deps.fetch ?? fetch,
            now: deps.now,
            signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
          })),
        });
      } catch {
        destinations.push(d);
      }
    }
    // Its time says when something last came of it, which the reports go by too.
    if (JSON.stringify(destinations) === JSON.stringify(report.destinations)) continue;
    await asSystem(deps.db, (tx) =>
      tx
        .update(privacyRequests)
        .set({ report: { ...report, destinations }, updatedAt: deps.now() })
        .where(eq(privacyRequests.id, job.id)),
    );
  }
  return open.length;
}

// B94: everything held on the person, in one file the API hands over once.
async function exportPerson(deps: PrivacyDeps, job: Request) {
  const ws = job.workspaceId;
  const id = asked(job);
  const held = await inWorkspace(deps.db, ws, async (tx) => {
    const who = await person(tx, ws, id);
    const p = who.profiles.length ? who.profiles : ["00000000-0000-0000-0000-000000000000"];
    const sends = await tx
      .select({
        eventId: events.eventId,
        event: events.name,
        type: events.type,
        destination: deliveries.destination,
        path: deliveries.path,
        status: deliveries.status,
        at: deliveries.updatedAt,
        payload: deliveries.payload,
      })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventRow))
      .where(and(eq(events.workspaceId, ws), theirEvents(who)));
    return {
      requested: { type: id.type, value: id.value, at: job.createdAt.toISOString() },
      ids: who.ids,
      profiles: who.profiles,
      identifiers: await tx
        .select({
          type: identifiers.type,
          value: identifiers.value,
          firstSeen: identifiers.firstSeen,
          lastSeen: identifiers.lastSeen,
        })
        .from(identifiers)
        .where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, p))),
      traits: await tx
        .select({ name: traits.name, value: traits.value, source: traits.source, at: traits.at })
        .from(traits)
        .where(and(eq(traits.workspaceId, ws), inArray(traits.profileId, p))),
      clickIds: await tx
        .select({ type: profileClickIds.type, value: profileClickIds.value, capturedAt: profileClickIds.capturedAt })
        .from(profileClickIds)
        .where(and(eq(profileClickIds.workspaceId, ws), inArray(profileClickIds.profileId, p))),
      audiences: await tx
        .select({
          audience: audienceMembers.audience,
          joinedAt: audienceMembers.joinedAt,
          leftAt: audienceMembers.leftAt,
        })
        .from(audienceMembers)
        .where(and(eq(audienceMembers.workspaceId, ws), inArray(audienceMembers.profileId, p))),
      consent: await tx
        .select({
          purpose: profileConsent.purpose,
          granted: profileConsent.granted,
          source: profileConsent.source,
          at: profileConsent.at,
        })
        .from(profileConsent)
        .where(and(eq(profileConsent.workspaceId, ws), inArray(profileConsent.profileId, p))),
      sends,
    };
  });
  const { ids, ...rest } = held;
  const file = { ...rest, events: await rawEvents(deps, job, ids) };
  return {
    file,
    report: {
      profiles: file.profiles.length,
      identifiers: file.identifiers.length,
      sends: file.sends.length,
      events: file.events.length,
    },
  };
}

// Every raw log line anchored on one of the person's identifiers: by hash from step 9, by value before.
async function rawEvents(deps: PrivacyDeps, job: Request, ids: Id[]): Promise<Record<string, unknown>[]> {
  const { s3, bucket } = deps;
  if (!s3 || !bucket) throw new Error("an export reads the raw log, which needs S3");
  const ws = job.workspaceId;
  const anchors = new Set(ids.flatMap((i) => [`${i.type}\n${idHash(i.type, i.value)}`, `${i.type}\n${i.value}`]));
  const out: Record<string, unknown>[] = [];
  let token: string | undefined;
  do {
    const list = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: `raw/ws=${ws}/`,
        ...(token ? { ContinuationToken: token } : {}),
      }),
    );
    const keys = (list.Contents ?? []).map((o) => o.Key!);
    const theirs: RawLogLine[][] = keys.map(() => []);
    await allOf(
      [...keys.entries()],
      async ([i, key]) => {
        const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key })).catch((err: Error) => {
          // Older than the raw log is kept, and gone since it was listed (B95).
          if (err.name !== "NoSuchKey") throw err;
        });
        if (!obj) return;
        theirs[i] = gunzipSync(Buffer.from(await obj.Body!.transformToByteArray()))
          .toString("utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as RawLogLine)
          .filter((l) => anchors.has(`${l.anchor.type}\n${l.anchor.value}`));
      },
      AT_ONCE,
    );
    const lines = theirs.flat();
    await inWorkspace(deps.db, ws, async (tx) => {
      for (const { line, event } of await openLines(tx, ws, lines))
        out.push({ ...event, messageId: line.id, receivedAt: line.rcv });
      // Still at it, so no other worker starts it over.
      await tx.update(privacyRequests).set({ updatedAt: deps.now() }).where(eq(privacyRequests.id, job.id));
    });
    token = list.IsTruncated ? list.NextContinuationToken : undefined;
  } while (token);
  return out;
}

// An export not fetched in 7 days is thrown away, with the identifier it was asked by.
export async function expireExports(db: Db): Promise<number> {
  const gone = await asSystem(db, (tx) =>
    tx
      .update(privacyRequests)
      .set({ file: null, value: null })
      .where(
        and(
          eq(privacyRequests.kind, "export"),
          sql`(${privacyRequests.file} is not null or ${privacyRequests.value} is not null)`,
          sql`${privacyRequests.updatedAt} < now() - interval '7 days'`,
          sql`${privacyRequests.status} in ('done', 'failed')`,
        ),
      )
      .returning({ id: privacyRequests.id }),
  );
  return gone.length;
}

// A person's events: those of their profiles, and by their ids those that never got a profile.
// An id alone would take in another person's event from a shared device.
function theirEvents(who: { profiles: string[]; ids: Id[] }) {
  const users = who.ids.filter((i) => i.type === "user_id").map((i) => i.value);
  const anons = who.ids.filter((i) => i.type === "anonymous_id").map((i) => i.value);
  const byId = [
    ...(users.length ? [inArray(events.userId, users)] : []),
    ...(anons.length ? [inArray(events.anonymousId, anons)] : []),
  ];
  return or(
    who.profiles.length ? inArray(events.profileId, who.profiles) : sql`false`,
    byId.length ? and(isNull(events.profileId), or(...byId)) : sql`false`,
  );
}
