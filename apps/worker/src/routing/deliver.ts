import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { decryptSecrets, payloadFor } from "@olanva/config";
import { maxAge, type DestinationModule, type Result, type RoutedEvent, type SendContext } from "@olanva/destinations";
import { asSystem, connections, deliveries, destinationState, destinationValues, events, plugins, sources, type Db, type Tx } from "@olanva/db";
import type { Clock } from "./clock.js";
import { eventTime, fromProfile } from "./enrich.js";
import type { VersionCache } from "./versions.js";

const RETRY_FOR_MS = 24 * 3_600_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 3_600_000;
const SEND_TIMEOUT_MS = 30_000;
// A Retry-After beyond this is treated as this.
const MAX_PAUSE_MS = 3_600_000;

export type DeliverDeps = {
  db: Db;
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  now: Clock;
  secretKey: Buffer;
  fetch?: typeof fetch;
  random?: () => number;
};

type Due = typeof deliveries.$inferSelect & { body: unknown; receivedAt: Date; country: string | null; currency: string | null; profileId: string | null };

// Sends due server deliveries, a batch per destination (B30 to B35).
export async function deliverDue(deps: DeliverDeps, limit = 1000): Promise<number> {
  const now = deps.now();
  return asSystem(deps.db, async (tx) => {
    // A destination paused by Retry-After waits (B33).
    const blocked = sql`not exists (select 1 from ${destinationState} s where s.workspace_id = ${deliveries.workspaceId} and s.destination = ${deliveries.destination} and s.blocked_until > ${now})`;
    const due = (await tx
      .select({ d: deliveries, body: events.body, receivedAt: events.receivedAt, country: sources.country, currency: sources.currency, profileId: events.profileId })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventRow))
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .where(and(inArray(deliveries.status, ["pending", "retrying"]), eq(deliveries.path, "server"), lte(deliveries.nextAt, now), blocked))
      .orderBy(asc(deliveries.nextAt), asc(deliveries.id))
      .limit(limit)
      .for("update", { of: deliveries, skipLocked: true })) as { d: typeof deliveries.$inferSelect; body: unknown; receivedAt: Date; country: string | null; currency: string | null; profileId: string | null }[];
    if (due.length === 0) return 0;

    const groups = new Map<string, Due[]>();
    for (const { d, body, receivedAt, country, currency, profileId } of due) {
      const k = `${d.workspaceId}\u0000${d.destination}\u0000${d.configVersion}`;
      groups.set(k, [...(groups.get(k) ?? []), { ...d, body, receivedAt, country, currency, profileId }]);
    }
    const paused = new Set<string>();
    for (const group of groups.values()) {
      const dest = `${group[0]!.workspaceId}\u0000${group[0]!.destination}`;
      if (paused.has(dest)) continue;
      try {
        // A savepoint, so what one destination breaks is undone alone and the rest is kept.
        if (await tx.transaction((own) => deliverGroup(deps, own, group, now))) paused.add(dest);
      } catch (err) {
        process.stderr.write(`delivery to ${group[0]!.destination} failed: ${err instanceof Error ? err.message : String(err)}\n`);
        for (const d of group) await retryOrDie(deps, tx, d, now, { ok: false, retryable: true, error: { message: "Olanva could not finish sending it" } });
      }
    }
    return due.length;
  });
}

// Returns true when the vendor paused the destination (B33).
async function deliverGroup(deps: DeliverDeps, tx: Tx, group: Due[], now: Date): Promise<boolean> {
  const first = group[0]!;
  // Another worker may have routed under a version this one has not loaded yet.
  if (!deps.versions.get(first.workspaceId, first.configVersion)) await deps.versions.refresh();
  const dest = deps.versions.get(first.workspaceId, first.configVersion)?.config.destinations[first.destination];
  const module = dest ? deps.catalogue[dest.module] : undefined;
  if (dest && !module) {
    // Routed just before its plugin was removed (B241).
    const [declared] = await tx.select({ package: plugins.package }).from(plugins).where(sql`${plugins.modules}->'modules' @> ${JSON.stringify([{ name: dest.module }])}::jsonb`);
    if (!declared) {
      for (const d of group) await finish(tx, d, now, { status: "skipped", skipReason: "plugin removed" });
      return false;
    }
    // A plugin that did not load on this worker (D30). Held until one loads.
    for (const d of group) await retryOrDie(deps, tx, d, now, { ok: false, retryable: true, error: { message: `module ${dest.module} is not loaded, see Tools` } });
    return false;
  }
  if (!dest || !module?.server) {
    for (const d of group) await finish(tx, d, now, { status: "dead", lastError: { message: "destination or its config version is gone" } });
    return false;
  }
  let settings: unknown;
  try {
    let secrets: Record<string, string> = {};
    if (dest.connection) {
      const [conn] = await tx.select().from(connections).where(and(eq(connections.workspaceId, first.workspaceId), eq(connections.name, dest.connection), isNull(connections.deletedAt)));
      if (!conn) throw new Error(`connection ${dest.connection} is missing`);
      secrets = decryptSecrets(deps.secretKey, conn.secrets);
    }
    settings = module.settings.parse({ ...dest.settings, ...secrets });
  } catch (err) {
    // Fixable by the marketer, so retry rather than lose the events.
    for (const d of group) await retryOrDie(deps, tx, d, now, { ok: false, retryable: true, error: { message: `settings: ${String(err instanceof Error ? err.message : err)}` } });
    return false;
  }

  // B187: an app that is also a source. Its account, and what this run has written to each record.
  let account: string | undefined;
  if (module.app) {
    try {
      account = await appAccount(module, settings, { fetch: deps.fetch ?? fetch, now: deps.now, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    } catch (err) {
      for (const d of group) await retryOrDie(deps, tx, d, now, { ok: false, retryable: true, error: { message: String(err instanceof Error ? err.message : err) } });
      return false;
    }
  }
  const written = new Map<string, Record<string, unknown>>();

  const ready: { d: Due; payload: unknown; write?: { key: string; values: Record<string, unknown> } }[] = [];
  for (const d of group) {
    // receivedAt as Segment names it, for vendors that need a time when the event has none.
    // A connector's event may name the person only by email or a CRM id. Vendors that key on an
    // id get the profile's, the same one for every event of that person (D27).
    const sent = await fromProfile(tx, module, { ...d, body: d.body as RoutedEvent });
    const body = sent["userId"] || sent["anonymousId"] || !d.profileId ? sent : { ...sent, anonymousId: d.profileId };
    const from = (sent["context"] as { connector?: { name?: string; account?: string } } | undefined)?.connector;
    if (module.app && from?.name === module.name && from.account === account) {
      await finish(tx, d, now, { status: "skipped", skipReason: "own account" });
      continue;
    }
    // By when it happened, as vendors refuse what happened too long ago whenever it arrived.
    // Meta refuses the whole request for one such event (B186).
    if (now.getTime() - Math.min(d.receivedAt.getTime(), eventTime(sent, d.receivedAt).getTime()) > maxAge(module, sent)) {
      await finish(tx, d, now, { status: "dead", lastError: { message: `happened longer ago than ${module.title} accepts` } });
      continue;
    }
    let p: Awaited<ReturnType<typeof payloadFor>>;
    try {
      p = await payloadFor(module, dest, body, settings, d);
    } catch (err) {
      // A plugin's own fault. Its events wait for a version that works, and nothing else does.
      await retryOrDie(deps, tx, d, now, { ok: false, retryable: true, error: { message: String(err instanceof Error ? err.message : err) } });
      continue;
    }
    if ("skip" in p) {
      await finish(tx, d, now, { status: "skipped", skipReason: p.skip });
      continue;
    }
    // B135: a payload that fails the module's validate is never sent.
    if (p.issues.length) {
      await finish(tx, d, now, { status: "dead", payload: p.payload, lastError: { message: p.issues.map((i) => `${i.field}: ${i.message}`).join("; "), field: p.issues[0]!.field, issues: p.issues } });
      continue;
    }
    if (module.app) {
      const w = module.app.write(p.payload);
      const before = written.get(w.key) ?? (await lastWritten(tx, d, w.key));
      const changed = Object.fromEntries(Object.entries(w.values).filter(([k, v]) => !before || JSON.stringify(before[k]) !== JSON.stringify(v)));
      if (before && Object.keys(changed).length === 0) {
        await finish(tx, d, now, { status: "skipped", skipReason: "unchanged" });
        continue;
      }
      written.set(w.key, { ...before, ...changed });
      ready.push({ d, payload: module.app.only(p.payload, changed), write: { key: w.key, values: changed } });
      continue;
    }
    ready.push({ d, payload: p.payload });
  }

  for (let i = 0; i < ready.length; i += module.server.batchSize) {
    const chunk = ready.slice(i, i + module.server.batchSize);
    const send = async (payloads: unknown[]): Promise<Result[]> => {
      try {
        return await module.server!.send(payloads, settings, { fetch: deps.fetch ?? fetch, now: deps.now, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
      } catch (err) {
        return payloads.map(() => ({ ok: false, retryable: true, error: { message: String(err instanceof Error ? err.message : err) } }));
      }
    };
    const from = Date.now();
    let results = await send(chunk.map((c) => c.payload));
    // Some vendors refuse a whole request for one bad event. Then each goes alone, so only it fails.
    if (chunk.length > 1 && results.every((r) => !r.ok && !r.retryable)) {
      results = [];
      for (const c of chunk) results.push(...(await send([c.payload])));
    }
    let paused = false;
    for (const [j, { d, payload, write }] of chunk.entries()) {
      const r = results[j] ?? { ok: false, retryable: true, error: { message: "module returned no result" } };
      if (!r.ok && r.retryAfter) {
        r.retryAfter = new Date(Math.min(r.retryAfter.getTime(), now.getTime() + MAX_PAUSE_MS));
        paused = true;
      }
      const known = !r.ok ? module.errors?.find((e) => e.match.test(r.error.message)) : undefined;
      if (r.ok && r.skipped) await finish(tx, d, now, { status: "skipped", skipReason: r.skipped, payload, attempts: d.attempts + 1 });
      else if (r.ok) {
        await finish(tx, d, now, { status: "sent", payload, response: r.response ?? null, attempts: d.attempts + 1 });
        if (write) await remember(tx, d, write, now);
      } else {
        const error = { ...r.error, ...(known ? { field: r.error.field ?? known.field, fix: known.fix } : {}) };
        if (r.retryAfter) await pause(tx, d, r.retryAfter);
        if (r.retryable) await retryOrDie(deps, tx, d, now, { ...r, error }, payload);
        else await finish(tx, d, now, { status: "dead", payload, lastError: error, attempts: d.attempts + 1 });
      }
    }
    // One that gave no answer in time would hold every other destination up again with the next.
    if (!paused && Date.now() - from >= SEND_TIMEOUT_MS) {
      await pause(tx, first as Due, new Date(now.getTime() + 60_000));
      return true;
    }
    // The rest stay due and go once the pause ends.
    if (paused) return true;
  }
  return false;
}

// Exponential backoff with jitter for 24 hours, then dead (B31). Retry-After sets the time (B33).
async function retryOrDie(deps: DeliverDeps, tx: Tx, d: Due, now: Date, r: Extract<Result, { ok: false }>, payload?: unknown) {
  const firstAt = d.firstAttemptAt ?? now;
  const attempts = d.attempts + 1;
  const backoff = Math.min(BACKOFF_BASE_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS) * (0.5 + (deps.random ?? Math.random)() / 2);
  const nextAt = r.retryAfter ?? new Date(now.getTime() + backoff);
  const expired = nextAt.getTime() - firstAt.getTime() > RETRY_FOR_MS;
  await finish(tx, d, now, {
    status: expired ? "dead" : "retrying",
    attempts,
    firstAttemptAt: firstAt,
    nextAt: expired ? null : nextAt,
    lastError: r.error,
    ...(payload === undefined ? {} : { payload }),
  });
}

async function pause(tx: Tx, d: Due, until: Date) {
  await tx
    .insert(destinationState)
    .values({ workspaceId: d.workspaceId, destination: d.destination, blockedUntil: until })
    .onConflictDoUpdate({ target: [destinationState.workspaceId, destinationState.destination], set: { blockedUntil: until } });
}

async function finish(tx: Tx, d: Due, now: Date, set: Partial<typeof deliveries.$inferInsert>) {
  await tx
    .update(deliveries)
    .set({
      firstAttemptAt: d.firstAttemptAt ?? now,
      // A send that waited for a routeFrom copy that never came (B27).
      fallback: d.fallback || d.waitingFor !== null,
      waitingFor: null,
      updatedAt: now,
      ...(set.status === "sent" || set.status === "dead" || set.status === "skipped" ? { nextAt: null } : {}),
      ...set,
    })
    .where(eq(deliveries.id, d.id));
}

// The account an app destination's credentials reach, kept an hour per set of credentials.
const accounts = new Map<string, { value: string; at: number }>();
async function appAccount(module: DestinationModule<any>, settings: unknown, ctx: SendContext): Promise<string> {
  const k = createHash("sha256").update(`${module.name}\u0000${JSON.stringify(settings)}`).digest("hex");
  const hit = accounts.get(k);
  if (hit && ctx.now().getTime() - hit.at < 3_600_000) return hit.value;
  const value = await module.app!.account(settings, ctx);
  accounts.set(k, { value, at: ctx.now().getTime() });
  return value;
}

// What was last written to an app's record, or undefined when nothing was.
async function lastWritten(tx: Tx, d: Due, key: string): Promise<Record<string, unknown> | undefined> {
  const [row] = await tx.select({ values: destinationValues.values }).from(destinationValues).where(and(eq(destinationValues.workspaceId, d.workspaceId), eq(destinationValues.destination, d.destination), eq(destinationValues.key, key)));
  return row?.values as Record<string, unknown> | undefined;
}

async function remember(tx: Tx, d: Due, write: { key: string; values: Record<string, unknown> }, now: Date) {
  await tx
    .insert(destinationValues)
    .values({ workspaceId: d.workspaceId, destination: d.destination, key: write.key, values: write.values, updatedAt: now })
    .onConflictDoUpdate({ target: [destinationValues.workspaceId, destinationValues.destination, destinationValues.key], set: { values: sql`${destinationValues.values} || excluded.values`, updatedAt: now } });
}
