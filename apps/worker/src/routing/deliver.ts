import { eventTime, fromProfiles, noBrowserConsent } from "@olanva/people";
import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { payloadFor } from "@olanva/config";
import { maxAge, type DestinationModule, type Result, type RoutedEvent, type SendContext } from "@olanva/plugin-kit";
import {
  asSystem,
  deliveries,
  destinationState,
  destinationValues,
  events,
  plugins,
  sources,
  type Db,
  type Tx,
} from "@olanva/db";
import { toolsOf } from "@olanva/plugins";
import { destinationSettings } from "../settings.js";
import type { Clock } from "./clock.js";
import type { VersionCache } from "./versions.js";

const RETRY_FOR_MS = 24 * 3_600_000;
// B365: how long events wait for a key that works, and how often it is tried.
const KEY_FOR_MS = 72 * 3_600_000;
const KEY_EVERY_MS = 15 * 60_000;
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

type Due = typeof deliveries.$inferSelect & {
  body: unknown;
  receivedAt: Date;
  country: string | null;
  currency: string | null;
  profileId: string | null;
};
type To = { ws: string; destination: string };
type Set_ = Partial<
  Pick<
    typeof deliveries.$inferInsert,
    "status" | "skipReason" | "attempts" | "nextAt" | "firstAttemptAt" | "payload" | "response" | "lastError"
  >
>;
type Outcome = { d: Due; set: Set_ };

// Destinations sent to at once by one worker, and requests to one of them.
const DESTINATIONS = 24;
const LANES = 16;
const CLAIM = 100;
const MOST_CLAIMED = 1_000;
// How long a lane keeps sending what it claimed before it hands the rest back.
const LANE_MS = 60_000;
// Longer than a lane and its last request can take.
const LEASE_MS = 3 * 60_000;

// Sends what is due now, to every destination side by side (B30 to B35). Returns how many it went through.
export async function deliverDue(deps: DeliverDeps, limit = 1000): Promise<number> {
  const waiting = await toSend(deps);
  let done = 0;
  const lane = async () => {
    for (let to = waiting.shift(); to; to = waiting.shift()) done += await deliverTo(deps, to, limit);
  };
  await Promise.all(Array.from({ length: Math.min(DESTINATIONS, waiting.length) }, lane));
  return done;
}

// The same without end. Each destination goes at its own pace, so a slow one holds up no other.
export function startDelivery(deps: DeliverDeps, intervalMs = 250): { stop: () => Promise<void> } {
  const busy = new Map<string, Promise<unknown>>();
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const say = (err: unknown) =>
    void process.stderr.write(`delivery failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  const look = async () => {
    try {
      for (const to of await toSend(deps)) {
        const k = `${to.ws}\n${to.destination}`;
        if (stopped || busy.has(k) || busy.size >= DESTINATIONS) continue;
        busy.set(
          k,
          deliverTo(deps, to, 20_000)
            .catch(say)
            .finally(() => busy.delete(k)),
        );
      }
    } catch (err) {
      say(err);
    }
    if (!stopped) timer = setTimeout(() => (looking = look()), intervalMs);
  };
  let looking = look();
  return {
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await looking;
      // What is on its way is finished, and lanes take no more.
      STOPPING.add(deps);
      await Promise.all(busy.values());
    },
  };
}
const STOPPING = new WeakSet<DeliverDeps>();

const sendable = sql`d.status in ('pending', 'retrying') and d.path = 'server'`;
const free = (now: Date) => sql`d.next_at <= ${now} and (d.leased_until is null or d.leased_until <= ${now})`;

// Every destination with something due, but for one paused by Retry-After (B33).
async function toSend(deps: DeliverDeps): Promise<To[]> {
  const now = deps.now();
  const r = await asSystem(deps.db, (tx) =>
    tx.execute<To>(sql`
      with recursive t(ws, destination) as (
        (select d.workspace_id, d.destination from deliveries d where ${sendable} order by d.workspace_id, d.destination limit 1)
        union all
        select n.* from t, lateral (select d.workspace_id, d.destination from deliveries d where ${sendable} and (d.workspace_id, d.destination) > (t.ws, t.destination) order by d.workspace_id, d.destination limit 1) n)
      select ws, destination from t
      where exists (select 1 from deliveries d where d.workspace_id = t.ws and d.destination = t.destination and ${sendable} and ${free(now)})
        and not exists (select 1 from destination_state s where s.workspace_id = t.ws and s.destination = t.destination and s.blocked_until > ${now})`),
  );
  return r.rows;
}

async function deliverTo(deps: DeliverDeps, to: To, limit: number): Promise<number> {
  const module = deps.catalogue[deps.versions.latest(to.ws)?.config.destinations[to.destination]?.module ?? ""];
  const batchSize = module?.server?.batchSize ?? CLAIM;
  const size = Math.min(MOST_CLAIMED, batchSize * Math.ceil(CLAIM / batchSize));
  let done = 0;
  // An app's writes depend on what was written before them, so they go one after another (B187).
  const lanes = module?.app ? 1 : (module?.server?.lanes ?? LANES);
  const lane = async () => {
    while (done < limit && !STOPPING.has(deps)) {
      const n = await deliverSome(deps, to, size);
      done += n;
      // Less than a full claim was the end of the queue.
      if (n < size) return;
    }
  };
  // One goes first, so a short queue isn't looked at eight times.
  const first = await deliverSome(deps, to, size);
  done += first;
  if (first === size) await Promise.all(Array.from({ length: lanes }, lane));
  return done;
}

// Claims some of a destination's, sends them with no transaction open, and writes how each went.
async function deliverSome(deps: DeliverDeps, to: To, size: number): Promise<number> {
  const now = deps.now();
  const due = await inTurn(`${to.ws}\n${to.destination}`, () => claim(deps.db, to, now, size));
  if (!due.length) return 0;
  let went: { outcomes: Outcome[]; back?: Due[]; pause?: Date };
  try {
    went = await sendAll(deps, due, now);
  } catch (err) {
    process.stderr.write(
      `delivery to ${to.destination} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
    );
    went = {
      outcomes: due.map((d) =>
        retry(deps, d, now, { ok: false, retryable: true, error: { message: "Olanva could not finish sending it" } }),
      ),
    };
  }
  await asSystem(deps.db, async (tx) => {
    if (went.pause) await pause(tx, to, went.pause);
    await finish(tx, went.outcomes, now);
    if (went.back?.length)
      await tx.execute(
        sql`update deliveries set leased_until = null where id = any(${sql.param(went.back.map((d) => d.id))}::bigint[])`,
      );
  });
  return went.pause ? 0 : due.length;
}

// This worker's lanes to one destination claim one after another, without holding a database
// connection as they wait.
const last = new Map<string, Promise<unknown>>();
async function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const before = last.get(key);
  const mine = (async () => {
    await before?.catch(() => undefined);
    return fn();
  })();
  last.set(key, mine);
  try {
    return await mine;
  } finally {
    if (last.get(key) === mine) last.delete(key);
  }
}

// Those due under one config version, leased so no other worker sends them too. A worker that
// dies leaves its lease to run out, and they go again (B30).
async function claim(db: Db, to: To, now: Date, size: number): Promise<Due[]> {
  return asSystem(db, async (tx) => {
    // One claims at a time, so each gets a full request's worth and not what another left between.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`deliver:${to.ws}:${to.destination}`}, 0))`);
    const mine = sql`d.workspace_id = ${to.ws} and d.destination = ${to.destination} and ${sendable} and ${free(now)}`;
    const taken = await tx.execute<{ id: string }>(sql`
      with t as materialized (select d.id, d.config_version, d.next_at from deliveries d where ${mine}
          and not exists (select 1 from destination_state s where s.workspace_id = ${to.ws} and s.destination = ${to.destination} and s.blocked_until > ${now})
        order by d.next_at, d.id limit ${size} for update of d skip locked),
      v as (select config_version from t order by next_at, id limit 1)
      -- One that waited for another source's copy goes now, so that copy can't take its place any more (B27).
      update deliveries d set leased_until = ${new Date(now.getTime() + LEASE_MS)}, fallback = d.fallback or d.waiting_for is not null, waiting_for = null from t, v where d.id = t.id and t.config_version = v.config_version returning d.id`);
    if (!taken.rows.length) return [];
    const rows = await tx
      .select({
        d: deliveries,
        body: events.body,
        receivedAt: events.receivedAt,
        country: sources.country,
        currency: sources.currency,
        profileId: events.profileId,
      })
      .from(deliveries)
      .innerJoin(events, eq(events.id, deliveries.eventRow))
      .innerJoin(sources, eq(sources.id, events.sourceId))
      .where(sql`${deliveries.id} = any(${sql.param(taken.rows.map((r) => r.id))}::bigint[])`)
      .orderBy(asc(deliveries.nextAt), asc(deliveries.id));
    return rows.map(({ d, ...e }) => ({ ...d, ...e }));
  });
}

// back: what there was no time left for. pause: until when the vendor wants no more (B33).
async function sendAll(
  deps: DeliverDeps,
  group: Due[],
  now: Date,
): Promise<{ outcomes: Outcome[]; back?: Due[]; pause?: Date }> {
  const outcomes: Outcome[] = [];
  const say = (d: Due, set: Set_) => void outcomes.push({ d, set });
  const again = (d: Due, message: string) =>
    void outcomes.push(retry(deps, d, now, { ok: false, retryable: true, error: { message } }));
  const all = (fn: (d: Due) => void) => (group.forEach(fn), { outcomes });
  const why = (err: unknown) => String(err instanceof Error ? err.message : err);
  const first = group[0]!;
  // Another worker may have routed under a version this one has not loaded yet.
  if (!deps.versions.get(first.workspaceId, first.configVersion)) await deps.versions.refresh();
  const dest = deps.versions.get(first.workspaceId, first.configVersion)?.config.destinations[first.destination];
  const module = dest ? deps.catalogue[dest.module] : undefined;
  if (dest && !module) {
    // Routed just before its plugin was removed (B241).
    // Whether a plugin that is here still has it, as one stopped may start again (B129).
    const rows = await asSystem(deps.db, (tx) =>
      tx.select({ package: plugins.package, modules: plugins.modules }).from(plugins),
    );
    const declared = rows.flatMap((r) => toolsOf(r)).find((m) => m.kind === "destination" && m.name === dest.module);
    return all((d) =>
      declared
        ? again(d, `${declared.title} is not loaded, see Tools`)
        : say(d, { status: "skipped", skipReason: "plugin removed" }),
    );
  }
  if (!dest || !module?.server)
    return all((d) => say(d, { status: "dead", lastError: { message: "destination or its config version is gone" } }));
  let settings: unknown;
  try {
    settings = await destinationSettings(deps, first.workspaceId, module, dest);
  } catch (err) {
    // Fixable by the marketer, so retry rather than lose the events.
    return all((d) => again(d, `settings: ${why(err)}`));
  }

  // B187: an app that is also a source. Its account, and the records this run writes to.
  let account: string | undefined;
  if (module.app) {
    try {
      account = await appAccount(module, settings, {
        fetch: deps.fetch ?? fetch,
        now: deps.now,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (err) {
      return all((d) => again(d, why(err)));
    }
  }
  const writing = new Set<string>();
  // Those that wait for one before them on the same record, as what they change hangs on how it goes.
  const held: Due[] = [];

  const bodies = await asSystem(deps.db, (tx) =>
    fromProfiles(
      tx,
      module,
      first.workspaceId,
      group.map((d) => ({ ...d, body: d.body as RoutedEvent })),
    ),
  );
  const ready: { d: Due; payload: unknown; write?: Write }[] = [];
  for (const [n, d] of group.entries()) {
    // receivedAt as Segment names it, for vendors that need a time when the event has none.
    // A connector's event may name the person only by email or a CRM id. Vendors that key on an
    // id get the person's own, else the profile's, the same one for every event of theirs (D27, B210).
    const sent = bodies[n]!;
    const named =
      sent["userId"] || sent["anonymousId"] || !d.profileId ? sent : { ...sent, ...ownId(module, sent, d.profileId) };
    // An event no browser collected got here on what the person chose before (B58), which an ad tool asks for.
    const body =
      module.category === "ads" && dest.purposes.length && noBrowserConsent(named)
        ? { ...named, context: { ...(named["context"] as object), consent: { purposes: dest.purposes } } }
        : named;
    const from = (sent["context"] as { connector?: { name?: string; account?: string } } | undefined)?.connector;
    if (module.app && from?.name === module.name && from.account === account) {
      say(d, { status: "skipped", skipReason: "own account" });
      continue;
    }
    // By when it happened, as vendors refuse what happened too long ago whenever it arrived.
    // Meta refuses the whole request for one such event (B186).
    if (
      now.getTime() - Math.min(d.receivedAt.getTime(), eventTime(sent, d.receivedAt).getTime()) >
      maxAge(module, sent)
    ) {
      say(d, { status: "dead", lastError: { message: `happened longer ago than ${module.title} accepts` } });
      continue;
    }
    try {
      const p = await payloadFor(module, dest, body, settings, d);
      if ("skip" in p) {
        say(d, { status: "skipped", skipReason: p.skip });
        continue;
      }
      // B135: a payload that fails the module's validate is never sent.
      if (p.issues.length) {
        say(d, {
          status: "dead",
          payload: p.payload,
          lastError: {
            message: p.issues.map((i) => `${i.field}: ${i.message}`).join("; "),
            field: p.issues[0]!.field,
            issues: p.issues,
          },
        });
        continue;
      }
      if (!module.app) {
        ready.push({ d, payload: p.payload });
        continue;
      }
      const w = module.app.write(p.payload);
      if (writing.has(w.key)) {
        held.push(d);
        continue;
      }
      const before = await asSystem(deps.db, (tx) => lastWritten(tx, d, w.key));
      const at: [number, number] = [d.receivedAt.getTime(), d.eventRow];
      const own = Object.entries(w.values).filter(([k]) => !isLater(before?.said[k], at));
      const said = Object.fromEntries(own.map(([k]) => [k, at]));
      const values = Object.fromEntries(
        own.filter(([k, v]) => !before || JSON.stringify(before.values[k]) !== JSON.stringify(v)),
      );
      if (before && Object.keys(values).length === 0) {
        if (own.length) await asSystem(deps.db, (tx) => remember(tx, d, { key: w.key, values, said }, now));
        say(d, { status: "skipped", skipReason: "unchanged" });
        continue;
      }
      writing.add(w.key);
      ready.push({ d, payload: module.app.only(p.payload, values), write: { key: w.key, values, said } });
    } catch (err) {
      // A plugin's own fault. Its events wait for a version that works, and nothing else does.
      again(d, why(err));
    }
  }

  const start = Date.now();
  const late = () => Date.now() - start > LANE_MS;
  const send = async (payloads: unknown[]): Promise<Result[]> => {
    try {
      return await module.server!.send(payloads, settings, {
        fetch: deps.fetch ?? fetch,
        now: deps.now,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (err) {
      return payloads.map(() => ({ ok: false, retryable: true, error: { message: why(err) } }));
    }
  };
  for (let i = 0; i < ready.length; i += module.server.batchSize) {
    if (late()) return { outcomes, back: [...held, ...ready.slice(i).map((x) => x.d)] };
    const chunk = ready.slice(i, i + module.server.batchSize);
    const from = Date.now();
    let results: (Result | undefined)[] = await send(chunk.map((c) => c.payload));
    // Some vendors refuse a whole request for one bad event. Then each goes alone, so only it fails.
    const back: Due[] = [];
    if (chunk.length > 1 && results.every((r) => r && !r.ok && !r.retryable && !refusedKey(r))) {
      results = new Array(chunk.length);
      let next = 0;
      const lane = async () => {
        for (let n = next++; n < chunk.length; n = next++)
          results[n] = late() ? undefined : (await send([chunk[n]!.payload]))[0];
      };
      await Promise.all(Array.from({ length: module.app ? 1 : (module.server.lanes ?? LANES) }, lane));
      if (late()) back.push(...chunk.filter((_, n) => !results[n]).map((c) => c.d));
    }
    let until: Date | undefined;
    for (const [n, { d, payload, write }] of chunk.entries()) {
      if (back.includes(d)) continue;
      const r = results[n] ?? { ok: false, retryable: true, error: { message: "module returned no result" } };
      if (refusedKey(r)) Object.assign(r, { retryable: true, retryAfter: new Date(now.getTime() + KEY_EVERY_MS) });
      if (!r.ok && r.retryAfter) {
        r.retryAfter = new Date(Math.min(r.retryAfter.getTime(), now.getTime() + MAX_PAUSE_MS));
        if (!until || r.retryAfter > until) until = r.retryAfter;
      }
      if (r.ok && r.skipped) say(d, { status: "skipped", skipReason: r.skipped, payload, attempts: d.attempts + 1 });
      else if (r.ok) {
        say(d, { status: "sent", payload, response: r.response ?? null, attempts: d.attempts + 1 });
        if (write) await asSystem(deps.db, (tx) => remember(tx, d, write, now));
      } else {
        const known = module.errors?.find((e) => e.match.test(r.error.message));
        const error = { ...r.error, ...(known ? { field: r.error.field ?? known.field, fix: known.fix } : {}) };
        if (r.retryable) outcomes.push(retry(deps, d, now, { ...r, error }, payload));
        else say(d, { status: "dead", payload, lastError: error, attempts: d.attempts + 1 });
      }
    }
    // One that gave no answer in time gets a minute's rest. The others stay due until the pause ends.
    if (!until && Date.now() - from >= SEND_TIMEOUT_MS) until = new Date(now.getTime() + 60_000);
    const rest = [...held, ...back, ...ready.slice(i + chunk.length).map((x) => x.d)];
    if (until) return { outcomes, back: rest, pause: until };
    if (back.length) return { outcomes, back: rest };
  }
  return { outcomes, back: held };
}

// The id a tool that keeps people by one knows someone by, for an event that came with none, such as a
// sale from a payment app. By the profile's when they have no other.
function ownId(
  module: DestinationModule<any>,
  e: RoutedEvent,
  profile: string,
): { userId: string } | { anonymousId: string } {
  const has = (type: string) =>
    module.match?.profile?.ids.includes(type)
      ? ((e["context"] as { externalIds?: { type: string; id: string }[] } | undefined)?.externalIds ?? []).find(
          (x) => x.type === type,
        )?.id
      : undefined;
  const userId = has("user_id");
  return userId ? { userId } : { anonymousId: has("anonymous_id") ?? profile };
}

// Whether a vendor turned the key away and not the event.
const refusedKey = (r: Result): r is Extract<Result, { ok: false }> => !r.ok && (r.signIn ?? r.error.status === 401);

// Exponential backoff with jitter for 24 hours, then dead (B31). Retry-After sets the time (B33).
function retry(deps: DeliverDeps, d: Due, now: Date, r: Extract<Result, { ok: false }>, payload?: unknown): Outcome {
  const firstAt = d.firstAttemptAt ?? now;
  const attempts = d.attempts + 1;
  const backoff =
    Math.min(BACKOFF_BASE_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS) * (0.5 + (deps.random ?? Math.random)() / 2);
  const nextAt = r.retryAfter ?? new Date(now.getTime() + backoff);
  const expired = nextAt.getTime() - firstAt.getTime() > (refusedKey(r) ? KEY_FOR_MS : RETRY_FOR_MS);
  return {
    d,
    set: {
      status: expired ? "dead" : "retrying",
      attempts,
      firstAttemptAt: firstAt,
      nextAt: expired ? null : nextAt,
      lastError: r.error,
      ...(payload === undefined ? {} : { payload }),
    },
  };
}

async function pause(tx: Tx, to: To, until: Date) {
  await tx
    .insert(destinationState)
    .values({ workspaceId: to.ws, destination: to.destination, blockedUntil: until })
    .onConflictDoUpdate({
      target: [destinationState.workspaceId, destinationState.destination],
      set: { blockedUntil: until },
    });
}

// How each went, written together. One that ended some other way meanwhile, such as with its
// plugin removed, stays as it is.
async function finish(tx: Tx, list: Outcome[], now: Date): Promise<void> {
  if (!list.length) return;
  const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
  const write = (sp: Tx, l: Outcome[]) => {
    const col = <T>(f: (o: Outcome) => T, type: string) => sql`${sql.param(l.map(f))}::${sql.raw(type)}[]`;
    return sp.execute(sql`
      update deliveries d set status = x.status, skip_reason = coalesce(x.skip, d.skip_reason), attempts = coalesce(x.attempts, d.attempts), next_at = x.next, first_attempt_at = coalesce(d.first_attempt_at, x.first),
        payload = coalesce(x.payload::jsonb, d.payload), response = coalesce(x.response::jsonb, d.response), last_error = coalesce(x.error::jsonb, d.last_error),
        leased_until = null, updated_at = ${now}
      from unnest(${col((o) => o.d.id, "bigint")}, ${col((o) => o.set.status!, "text")}, ${col((o) => o.set.skipReason ?? null, "text")}, ${col((o) => o.set.attempts ?? null, "int")}, ${col((o) => o.set.nextAt?.toISOString() ?? null, "timestamptz")}, ${col((o) => (o.set.firstAttemptAt ?? now).toISOString(), "timestamptz")},
        ${col((o) => json(o.set.payload), "text")}, ${col((o) => json(o.set.response), "text")}, ${col((o) => json(o.set.lastError), "text")}) x(id, status, skip, attempts, next, first, payload, response, error)
      where d.id = x.id and d.status in ('pending', 'retrying')`);
  };
  try {
    await tx.transaction((sp) => write(sp, list));
  } catch (err) {
    // One answer that can't be kept, such as with a character Postgres refuses, loses only itself.
    for (const o of list)
      await tx
        .transaction((sp) => write(sp, [o]))
        .catch(() =>
          write(tx, [
            {
              d: o.d,
              set: {
                status: o.set.status!,
                attempts: o.d.attempts + 1,
                nextAt: o.set.nextAt ?? null,
                lastError: {
                  message: `Its answer could not be kept: ${err instanceof Error ? err.message.slice(0, 300) : "unknown"}`,
                },
              },
            },
          ]),
        );
  }
}

// The account an app destination's credentials reach, kept an hour per set of credentials.
const accounts = new Map<string, { value: string; at: number }>();
async function appAccount(module: DestinationModule<any>, settings: unknown, ctx: SendContext): Promise<string> {
  const k = createHash("sha256")
    .update(`${module.name}\u0000${JSON.stringify(settings)}`)
    .digest("hex");
  const hit = accounts.get(k);
  if (hit && ctx.now().getTime() - hit.at < 3_600_000) return hit.value;
  const value = await module.app!.account(settings, ctx);
  accounts.set(k, { value, at: ctx.now().getTime() });
  return value;
}

// What goes to an app's record: the values, and when each one it names was said.
type Said = Record<string, [at: number, row: number]>;
type Write = { key: string; values: Record<string, unknown>; said: Said };

const isLater = (a: [number, number] | undefined, b: [number, number]) =>
  !!a && (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]));

// What was last written to an app's record, or undefined when nothing was.
async function lastWritten(tx: Tx, d: Due, key: string): Promise<Omit<Write, "key"> | undefined> {
  const [row] = await tx
    .select({ values: destinationValues.values, said: destinationValues.said })
    .from(destinationValues)
    .where(
      and(
        eq(destinationValues.workspaceId, d.workspaceId),
        eq(destinationValues.destination, d.destination),
        eq(destinationValues.key, key),
      ),
    );
  return row as Omit<Write, "key"> | undefined;
}

async function remember(tx: Tx, d: Due, write: Write, now: Date) {
  await tx
    .insert(destinationValues)
    .values({ workspaceId: d.workspaceId, destination: d.destination, ...write, updatedAt: now })
    .onConflictDoUpdate({
      target: [destinationValues.workspaceId, destinationValues.destination, destinationValues.key],
      set: {
        values: sql`${destinationValues.values} || excluded.values`,
        said: sql`${destinationValues.said} || excluded.said`,
        updatedAt: now,
      },
    });
}
