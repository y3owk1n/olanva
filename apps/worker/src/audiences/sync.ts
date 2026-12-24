import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  e164,
  normalise,
  type Audience,
  type DestinationModule,
  type Member,
  type MemberKey,
  type SendContext,
} from "@olanva/plugin-kit";
import { audienceSent, audienceSyncs, inWorkspace, traits, type Db } from "@olanva/db";
import { allOf } from "../loop.js";
import type { Clock } from "../routing/clock.js";
import type { VersionCache } from "../routing/versions.js";
import { destinationSettings } from "../settings.js";

export type SyncDeps = {
  db: Db;
  versions: VersionCache;
  catalogue: Record<string, DestinationModule<any>>;
  secretKey: Buffer;
  now: Clock;
  fetch?: typeof fetch;
  socket?: SendContext["socket"];
};

const SYNC_EVERY_MS = 15 * 60_000;
const RECONCILE_EVERY_MS = 24 * 3_600_000;
const STATUS_EVERY_MS = 3_600_000;

type Target = {
  ws: string;
  audience: string;
  name: string;
  destination: string;
  a: Audience<unknown>;
  purposes: string[];
};
// What the ledger keeps of a member: its keys, and a digest of the traits sent (B190).
type Keys = Partial<Record<MemberKey, string[]>> & { t?: string };
const TYPES: MemberKey[] = ["email", "phone", "user_id"];

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const sorted = (o: Record<string, unknown>) =>
  JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))));
// By sorted keys, as jsonb gives them back in its own order.
const same = (x: Keys, y: Keys) => sorted(x) === sorted(y);
const ledger = (m: Member): Keys => {
  const { traits: tr, ...keys } = m;
  return { ...keys, ...(tr ? { t: sha256(sorted(tr)) } : {}) };
};
const member = ({ t: _t, ...keys }: Keys): Member => keys;

// D25, B111, B112, B116: each audience at each of its destinations, every 15 minutes. What the
// vendor holds is kept per member as hashes (audience_sent), so a delta never needs the person's
// identifiers again, and a removal works after they are erased.
export async function syncAudiences(deps: SyncDeps): Promise<number> {
  await deps.versions.refresh();
  return allOf(deps.versions.workspaces(), (ws) => syncWorkspace(deps, ws));
}

export async function syncWorkspace(deps: SyncDeps, ws: string): Promise<number> {
  let synced = 0;
  const config = deps.versions.latest(ws)?.config;
  if (!config) return 0;
  const pair = (audience: string, destination: string) => `${audience}\n${destination}`;
  const targets: Target[] = [];
  // Lists the vendor may still hold that are not synced now: a destination turned off, or an
  // audience taken off one. They keep their ledger, so erased people are still removed (B116),
  // and a list turned back on catches up with its leavers.
  const quiet: Target[] = [];
  const audienceOf = (destination: string) => {
    const d = config.destinations[destination];
    const a = d ? deps.catalogue[d.module]?.audience : undefined;
    return a ? { d: d!, a } : undefined;
  };
  for (const [audience, au] of Object.entries(config.audiences))
    for (const destination of au.destinations) {
      const m = audienceOf(destination);
      if (m)
        (m.d.enabled ? targets : quiet).push({
          ws,
          audience,
          name: au.name,
          destination,
          a: m.a,
          purposes: m.d.purposes,
        });
    }
  const named = new Set([...targets, ...quiet].map((t) => pair(t.audience, t.destination)));
  const held = await inWorkspace(deps.db, ws, (tx) =>
    tx
      .select({ audience: audienceSyncs.audience, destination: audienceSyncs.destination })
      .from(audienceSyncs)
      .where(eq(audienceSyncs.workspaceId, ws)),
  );
  for (const h of held) {
    const m = named.has(pair(h.audience, h.destination)) ? undefined : audienceOf(h.destination);
    if (m)
      quiet.push({
        ws,
        audience: h.audience,
        name: h.audience,
        destination: h.destination,
        a: m.a,
        purposes: m.d.purposes,
      });
  }
  await forgetUnpublished(
    deps,
    ws,
    [...targets, ...quiet].map((t) => pair(t.audience, t.destination)),
  );
  for (const t of [...targets, ...quiet]) {
    if (!(await lease(deps, t))) continue;
    let error: string | null = null;
    try {
      const d = config.destinations[t.destination]!;
      const settings = await destinationSettings(deps, ws, deps.catalogue[d.module]!, d);
      const ctx = { fetch: deps.fetch ?? fetch, now: deps.now };
      if (targets.includes(t)) await syncOne(deps, t, settings, ctx);
      else await removeErased(deps, t, settings, ctx);
      synced++;
    } catch (err) {
      error = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
    }
    await inWorkspace(deps.db, ws, (tx) =>
      tx
        .update(audienceSyncs)
        .set({
          leaseUntil: null,
          lastError: error,
          ...(error ? { lastErrorAt: deps.now() } : { lastSyncAt: deps.now() }),
        })
        .where(where(t)),
    );
  }
  return synced;
}

const where = (t: Target) =>
  and(
    eq(audienceSyncs.workspaceId, t.ws),
    eq(audienceSyncs.audience, t.audience),
    eq(audienceSyncs.destination, t.destination),
  );

// A destination removed from the config can no longer be reached, so nothing of its lists is
// kept. Its vendor lists stay, which a campaign may use.
async function forgetUnpublished(deps: SyncDeps, ws: string, live: string[]) {
  await inWorkspace(deps.db, ws, async (tx) => {
    const pair = sql`(audience || E'\\n' || destination)`;
    const keep = live.length
      ? sql`${pair} not in (${sql.join(
          live.map((l) => sql`${l}`),
          sql`, `,
        )})`
      : sql`true`;
    await tx.delete(audienceSent).where(and(eq(audienceSent.workspaceId, ws), keep));
    await tx.delete(audienceSyncs).where(and(eq(audienceSyncs.workspaceId, ws), keep));
  });
}

async function lease(deps: SyncDeps, t: Target): Promise<boolean> {
  return inWorkspace(deps.db, t.ws, async (tx) => {
    await tx
      .insert(audienceSyncs)
      .values({ workspaceId: t.ws, audience: t.audience, destination: t.destination })
      .onConflictDoNothing();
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
// granted (B112), as their hashes (D14) or an engagement tool's values, with the traits it chose.
// A member with nothing to match by is left out.
async function wanted(deps: SyncDeps, t: Target, settings: unknown): Promise<Map<string, Member>> {
  const types = [...new Set(t.a.keys.map((k) => k.type))];
  const rows = await inWorkspace(
    deps.db,
    t.ws,
    async (tx) =>
      (
        await tx.execute<{ profile_id: string; type: MemberKey; value: string }>(sql`
      select m.profile_id, i.type, i.value from audience_members m
      join identifiers i on i.workspace_id = m.workspace_id and i.profile_id = m.profile_id and i.type in (${sql.join(
        types.map((x) => sql`${x}`),
        sql`, `,
      )})
      where m.workspace_id = ${t.ws} and m.audience = ${t.audience} and m.left_at is null
      ${
        t.purposes.length
          ? sql`and (select count(*) from profile_consent c where c.workspace_id = m.workspace_id and c.profile_id = m.profile_id and c.granted
              and c.purpose in (${sql.join(
                t.purposes.map((p) => sql`${p}`),
                sql`, `,
              )})) = ${t.purposes.length}`
          : sql``
      }`)
      ).rows,
  );
  const out = new Map<string, Member>();
  for (const r of rows) {
    for (const k of t.a.keys.filter((k) => k.type === r.type)) {
      const n = normalise(k.kind, r.value, undefined, e164);
      if (!n) continue;
      const keys = out.get(r.profile_id) ?? {};
      keys[r.type] = [...new Set([...(keys[r.type] ?? []), t.a.plain ? n : sha256(n)])].sort();
      out.set(r.profile_id, keys);
    }
  }
  const chosen = t.a.traits?.(settings) ?? [];
  if (chosen.length && out.size) {
    const ids = [...out.keys()];
    for (const c of chunks(ids, 1000)) {
      const rows = await inWorkspace(deps.db, t.ws, (tx) =>
        tx
          .select({ profileId: traits.profileId, name: traits.name, value: traits.value })
          .from(traits)
          .where(and(eq(traits.workspaceId, t.ws), inArray(traits.profileId, c), inArray(traits.name, chosen))),
      );
      for (const id of c) out.get(id)!.traits = {};
      for (const r of rows) out.get(r.profileId)!.traits![r.name] = r.value;
    }
  }
  return out;
}

// For a list not synced now: the people erased since are removed from it, and from the ledger.
async function removeErased(deps: SyncDeps, t: Target, settings: unknown, ctx: SendContext) {
  const [state] = await inWorkspace(deps.db, t.ws, (tx) => tx.select().from(audienceSyncs).where(where(t)));
  // A replace list is only ever sent whole, so it changes at its next full sync.
  if (!state?.listId || t.a.mode !== "delta") return;
  const erased = await inWorkspace(deps.db, t.ws, (tx) =>
    tx
      .select({ profileId: audienceSent.profileId, keys: audienceSent.keys })
      .from(audienceSent)
      .where(
        and(
          eq(audienceSent.workspaceId, t.ws),
          eq(audienceSent.audience, t.audience),
          eq(audienceSent.destination, t.destination),
          sql`not exists (select 1 from profiles p where p.workspace_id = ${audienceSent.workspaceId} and p.id = ${audienceSent.profileId})`,
        ),
      ),
  );
  for (const c of chunks(erased, t.a.batchSize)) {
    await t.a.remove!(
      state.listId,
      c.map((r) => member(r.keys as Keys)),
      settings,
      ctx,
    );
    await inWorkspace(deps.db, t.ws, (tx) =>
      tx.delete(audienceSent).where(
        and(
          eq(audienceSent.workspaceId, t.ws),
          eq(audienceSent.audience, t.audience),
          eq(audienceSent.destination, t.destination),
          inArray(
            audienceSent.profileId,
            c.map((r) => r.profileId),
          ),
        ),
      ),
    );
  }
}

const chunks = <T>(xs: T[], n: number) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function syncOne(deps: SyncDeps, t: Target, settings: unknown, ctx: SendContext) {
  const [state] = await inWorkspace(deps.db, t.ws, (tx) => tx.select().from(audienceSyncs).where(where(t)));
  const want = await wanted(deps, t, settings);
  const keysOf = new Map([...want].map(([p, m]) => [p, ledger(m)]));
  const held = new Map(
    (
      await inWorkspace(deps.db, t.ws, (tx) =>
        tx
          .select()
          .from(audienceSent)
          .where(
            and(
              eq(audienceSent.workspaceId, t.ws),
              eq(audienceSent.audience, t.audience),
              eq(audienceSent.destination, t.destination),
            ),
          ),
      )
    ).map((r) => [r.profileId, r.keys as Keys]),
  );
  const now = deps.now();
  const reconcile = !state?.reconciledAt || state.reconciledAt.getTime() <= now.getTime() - RECONCILE_EVERY_MS;
  const adds = [...want].filter(([p]) => reconcile || !held.has(p) || !same(held.get(p)!, keysOf.get(p)!));
  const gone = [...held.keys()].filter((p) => !want.has(p) || !same(held.get(p)!, keysOf.get(p)!));
  let list = state?.listId ?? null;
  let skipped = 0;
  let stuck: unknown;
  const write = (fn: Parameters<typeof inWorkspace>[2]) => inWorkspace(deps.db, t.ws, fn);
  const pk = (p: string) => ({ workspaceId: t.ws, audience: t.audience, destination: t.destination, profileId: p });

  if (t.a.mode === "replace") {
    if (adds.length || gone.length) {
      list = await t.a.replace!(list, t.name, [...want.values()], settings, ctx);
      await write(async (tx) => {
        await tx.update(audienceSyncs).set({ listId: list }).where(where(t));
        await tx
          .delete(audienceSent)
          .where(
            and(
              eq(audienceSent.workspaceId, t.ws),
              eq(audienceSent.audience, t.audience),
              eq(audienceSent.destination, t.destination),
            ),
          );
        for (const c of chunks([...keysOf], 1000))
          await tx.insert(audienceSent).values(c.map(([p, keys]) => ({ ...pk(p), keys })));
      });
    }
  } else {
    if (!list) {
      list = await t.a.create!(t.name, settings, ctx);
      await write((tx) => tx.update(audienceSyncs).set({ listId: list }).where(where(t)));
    }
    // Keys the vendor holds that no member still has: a leaver's, or an email someone changed.
    const kept = Object.fromEntries(TYPES.map((type) => [type, new Set<string>()])) as Record<MemberKey, Set<string>>;
    for (const k of want.values()) for (const type of TYPES) for (const h of k[type] ?? []) kept[type].add(h);
    const removals = gone
      .map((p): [string, Member] => {
        const old = held.get(p)!;
        const m: Member = {};
        for (const type of TYPES) {
          const left = (old[type] ?? []).filter((h) => !kept[type].has(h));
          if (left.length) m[type] = left;
        }
        return [p, m];
      })
      .filter(([, m]) => Object.keys(m).length);
    // Meta, for one, takes nobody off a list that would get too small. Those who joined still go on, and it
    // is tried again with the reason shown.
    try {
      for (const c of chunks(removals, t.a.batchSize))
        await t.a.remove!(
          list,
          c.map(([, m]) => m),
          settings,
          ctx,
        );
    } catch (err) {
      stuck = err;
    }
    const left = stuck ? [] : gone.filter((p) => !want.has(p));
    for (const c of chunks(left, 1000))
      await write((tx) =>
        tx
          .delete(audienceSent)
          .where(
            and(
              eq(audienceSent.workspaceId, t.ws),
              eq(audienceSent.audience, t.audience),
              eq(audienceSent.destination, t.destination),
              inArray(audienceSent.profileId, c),
            ),
          ),
      );
    for (const c of chunks(adds, t.a.batchSize)) {
      // A long list takes longer than the lease, and no other worker may start on it meanwhile.
      await write((tx) =>
        tx
          .update(audienceSyncs)
          .set({ leaseUntil: sql`now() + interval '30 minutes'` })
          .where(where(t)),
      );
      const r = await t.a.add!(
        list,
        c.map(([, m]) => m),
        settings,
        ctx,
      );
      const refused = new Set(r?.refused ?? []);
      skipped += refused.size + (r?.skipped ?? 0);
      await write(async (tx) => {
        for (const [p] of c.filter(([p], i) => !refused.has(i) && !(stuck && held.has(p)))) {
          const keys = keysOf.get(p)!;
          await tx
            .insert(audienceSent)
            .values({ ...pk(p), keys })
            .onConflictDoUpdate({
              target: [
                audienceSent.workspaceId,
                audienceSent.audience,
                audienceSent.destination,
                audienceSent.profileId,
              ],
              set: { keys },
            });
        }
      });
    }
  }
  if (reconcile) await write((tx) => tx.update(audienceSyncs).set({ reconciledAt: now }).where(where(t)));
  if (stuck) throw stuck;
  // B115: what the vendor reports, hourly or after a change. A tool with no figures to report
  // shows how many people it did not have (D29).
  const last = (state?.vendorStatus as { at?: string } | null)?.at;
  if (list && !t.a.status && (adds.length || !last)) {
    await write((tx) =>
      tx
        .update(audienceSyncs)
        .set({ vendorStatus: { status: "synced", ...(skipped ? { detail: { skipped } } : {}), at: now.toISOString() } })
        .where(where(t)),
    );
  }
  if (
    list &&
    t.a.status &&
    (adds.length || gone.length || !last || Date.parse(last) <= now.getTime() - STATUS_EVERY_MS)
  ) {
    const status = await t.a.status(list, settings, ctx);
    await write((tx) =>
      tx
        .update(audienceSyncs)
        .set({ vendorStatus: { ...status, at: now.toISOString() } })
        .where(where(t)),
    );
  }
}
