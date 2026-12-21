import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { e164, normalise, type Audience, type DestinationModule, type Member, type SendContext } from "@fluxwren/destinations";
import { audienceSent, audienceSyncs, inWorkspace, type Db } from "@fluxwren/db";
import type { Clock } from "../routing/clock.js";
import type { VersionCache } from "../routing/versions.js";
import { destinationSettings } from "../settings.js";

export type SyncDeps = { db: Db; versions: VersionCache; catalogue: Record<string, DestinationModule<any>>; secretKey: Buffer; now: Clock; fetch?: typeof fetch };

const SYNC_EVERY_MS = 15 * 60_000;
const RECONCILE_EVERY_MS = 24 * 3_600_000;
const STATUS_EVERY_MS = 3_600_000;

type Target = { ws: string; audience: string; name: string; destination: string; a: Audience<unknown>; purposes: string[] };
type Keys = Member;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const same = (x: Keys, y: Keys) => JSON.stringify(x) === JSON.stringify(y);

// D25, B111, B112, B116: each audience at each of its destinations, every 15 minutes. What the
// vendor holds is kept per member as hashes (audience_sent), so a delta never needs the person's
// identifiers again, and a removal works after they are erased.
export async function syncAudiences(deps: SyncDeps): Promise<number> {
  await deps.versions.refresh();
  let synced = 0;
  for (const ws of deps.versions.workspaces()) {
    const config = deps.versions.latest(ws)!.config;
    const targets: Target[] = [];
    const named: string[] = [];
    for (const [audience, au] of Object.entries(config.audiences))
      for (const destination of au.destinations) {
        const d = config.destinations[destination];
        const a = d ? deps.catalogue[d.module]?.audience : undefined;
        if (!a) continue;
        // A destination turned off keeps its ledger, so leavers are removed when it is back on.
        named.push(`${audience}\n${destination}`);
        if (d!.enabled) targets.push({ ws, audience, name: au.name, destination, a, purposes: d!.purposes });
      }
    await forgetUnpublished(deps, ws, named);
    for (const t of targets) {
      if (!(await lease(deps, t))) continue;
      let error: string | null = null;
      try {
        const d = config.destinations[t.destination]!;
        const settings = await destinationSettings(deps, ws, deps.catalogue[d.module]!, d);
        await syncOne(deps, t, settings, { fetch: deps.fetch ?? fetch, now: deps.now });
        synced++;
      } catch (err) {
        error = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
      }
      await inWorkspace(deps.db, ws, (tx) =>
        tx
          .update(audienceSyncs)
          .set({ leaseUntil: null, lastError: error, ...(error ? { lastErrorAt: deps.now() } : { lastSyncAt: deps.now() }) })
          .where(where(t)),
      );
    }
  }
  return synced;
}

const where = (t: Target) => and(eq(audienceSyncs.workspaceId, t.ws), eq(audienceSyncs.audience, t.audience), eq(audienceSyncs.destination, t.destination));

// An audience taken off a destination keeps its vendor list, which a campaign may use, but nothing
// of it is kept here.
async function forgetUnpublished(deps: SyncDeps, ws: string, live: string[]) {
  await inWorkspace(deps.db, ws, async (tx) => {
    const pair = sql`(audience || E'\\n' || destination)`;
    const keep = live.length ? sql`${pair} not in (${sql.join(live.map((l) => sql`${l}`), sql`, `)})` : sql`true`;
    await tx.delete(audienceSent).where(and(eq(audienceSent.workspaceId, ws), keep));
    await tx.delete(audienceSyncs).where(and(eq(audienceSyncs.workspaceId, ws), keep));
  });
}

async function lease(deps: SyncDeps, t: Target): Promise<boolean> {
  return inWorkspace(deps.db, t.ws, async (tx) => {
    await tx.insert(audienceSyncs).values({ workspaceId: t.ws, audience: t.audience, destination: t.destination }).onConflictDoNothing();
    const got = await tx
      .update(audienceSyncs)
      .set({ leaseUntil: sql`now() + interval '30 minutes'` })
      .where(
        and(
          where(t),
          sql`(${audienceSyncs.leaseUntil} is null or ${audienceSyncs.leaseUntil} < now())`,
          sql`(${audienceSyncs.lastSyncAt} is null or ${audienceSyncs.lastSyncAt} <= ${new Date(deps.now().getTime() - SYNC_EVERY_MS)})`,
          // A failure waits the same interval, so a bad token is not tried every minute.
          sql`(${audienceSyncs.lastErrorAt} is null or ${audienceSyncs.lastErrorAt} <= ${new Date(deps.now().getTime() - SYNC_EVERY_MS)})`,
        ),
      )
      .returning({ ws: audienceSyncs.workspaceId });
    return got.length > 0;
  });
}

// The members a vendor may hold now: in the audience, with each of the destination's purposes
// granted (B112), as their hashes (D14). A member with nothing to match by is left out.
async function wanted(deps: SyncDeps, t: Target): Promise<Map<string, Keys>> {
  const types = [...new Set(t.a.keys.map((k) => k.type))];
  const rows = await inWorkspace(deps.db, t.ws, async (tx) =>
    (
      await tx.execute<{ profile_id: string; type: "email" | "phone"; value: string }>(sql`
      select m.profile_id, i.type, i.value from audience_members m
      join identifiers i on i.workspace_id = m.workspace_id and i.profile_id = m.profile_id and i.type in (${sql.join(types.map((x) => sql`${x}`), sql`, `)})
      where m.workspace_id = ${t.ws} and m.audience = ${t.audience} and m.left_at is null
      ${
        t.purposes.length
          ? sql`and (select count(*) from profile_consent c where c.workspace_id = m.workspace_id and c.profile_id = m.profile_id and c.granted
              and c.purpose in (${sql.join(t.purposes.map((p) => sql`${p}`), sql`, `)})) = ${t.purposes.length}`
          : sql``
      }`)
    ).rows,
  );
  const out = new Map<string, Keys>();
  for (const r of rows) {
    for (const k of t.a.keys.filter((k) => k.type === r.type)) {
      const n = normalise(k.kind, r.value, undefined, e164);
      if (!n) continue;
      const keys = out.get(r.profile_id) ?? {};
      keys[r.type] = [...new Set([...(keys[r.type] ?? []), sha256(n)])].sort();
      out.set(r.profile_id, keys);
    }
  }
  return out;
}

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function syncOne(deps: SyncDeps, t: Target, settings: unknown, ctx: SendContext) {
  const [state] = await inWorkspace(deps.db, t.ws, (tx) => tx.select().from(audienceSyncs).where(where(t)));
  const want = await wanted(deps, t);
  const held = new Map(
    (await inWorkspace(deps.db, t.ws, (tx) => tx.select().from(audienceSent).where(and(eq(audienceSent.workspaceId, t.ws), eq(audienceSent.audience, t.audience), eq(audienceSent.destination, t.destination))))).map(
      (r) => [r.profileId, r.keys as Keys],
    ),
  );
  const now = deps.now();
  const reconcile = !state?.reconciledAt || state.reconciledAt.getTime() <= now.getTime() - RECONCILE_EVERY_MS;
  const adds = [...want].filter(([p, k]) => reconcile || !held.has(p) || !same(held.get(p)!, k));
  const gone = [...held.keys()].filter((p) => !want.has(p) || !same(held.get(p)!, want.get(p)!));
  let list = state?.listId ?? null;
  const ledger = (fn: Parameters<typeof inWorkspace>[2]) => inWorkspace(deps.db, t.ws, fn);
  const pk = (p: string) => ({ workspaceId: t.ws, audience: t.audience, destination: t.destination, profileId: p });

  if (t.a.mode === "replace") {
    if (adds.length || gone.length) {
      list = await t.a.replace!(list, t.name, [...want.values()], settings, ctx);
      await ledger(async (tx) => {
        await tx.update(audienceSyncs).set({ listId: list }).where(where(t));
        await tx.delete(audienceSent).where(and(eq(audienceSent.workspaceId, t.ws), eq(audienceSent.audience, t.audience), eq(audienceSent.destination, t.destination)));
        for (const c of chunks([...want], 1000)) await tx.insert(audienceSent).values(c.map(([p, keys]) => ({ ...pk(p), keys })));
      });
    }
  } else {
    if (!list) {
      list = await t.a.create!(t.name, settings, ctx);
      await ledger((tx) => tx.update(audienceSyncs).set({ listId: list }).where(where(t)));
    }
    // Hashes the vendor holds that no member still has: a leaver's, or an email someone changed.
    const kept = { email: new Set<string>(), phone: new Set<string>() };
    for (const k of want.values()) for (const type of ["email", "phone"] as const) for (const h of k[type] ?? []) kept[type].add(h);
    const removals = gone
      .map((p): [string, Member] => {
        const old = held.get(p)!;
        const m: Member = {};
        for (const type of ["email", "phone"] as const) {
          const left = (old[type] ?? []).filter((h) => !kept[type].has(h));
          if (left.length) m[type] = left;
        }
        return [p, m];
      })
      .filter(([, m]) => Object.keys(m).length);
    for (const c of chunks(removals, t.a.batchSize)) await t.a.remove!(list, c.map(([, m]) => m), settings, ctx);
    const left = gone.filter((p) => !want.has(p));
    for (const c of chunks(left, 1000)) await ledger((tx) => tx.delete(audienceSent).where(and(eq(audienceSent.workspaceId, t.ws), eq(audienceSent.audience, t.audience), eq(audienceSent.destination, t.destination), inArray(audienceSent.profileId, c))));
    for (const c of chunks(adds, t.a.batchSize)) {
      await t.a.add!(list, c.map(([, m]) => m), settings, ctx);
      await ledger(async (tx) => {
        for (const [p, keys] of c) await tx.insert(audienceSent).values({ ...pk(p), keys }).onConflictDoUpdate({ target: [audienceSent.workspaceId, audienceSent.audience, audienceSent.destination, audienceSent.profileId], set: { keys } });
      });
    }
  }
  if (reconcile) await ledger((tx) => tx.update(audienceSyncs).set({ reconciledAt: now }).where(where(t)));
  // B115: what the vendor reports, hourly or after a change.
  const last = (state?.vendorStatus as { at?: string } | null)?.at;
  if (list && (adds.length || gone.length || !last || Date.parse(last) <= now.getTime() - STATUS_EVERY_MS)) {
    const status = await t.a.status(list, settings, ctx);
    await ledger((tx) => tx.update(audienceSyncs).set({ vendorStatus: { ...status, at: now.toISOString() } }).where(where(t)));
  }
}
