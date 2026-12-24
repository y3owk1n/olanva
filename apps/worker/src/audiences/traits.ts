import { and, eq, inArray, sql } from "drizzle-orm";
import { identityRules, normaliseId, type Config } from "@olanva/config";
import { identifiers, inWorkspace, profiles, traitQueryState, traits } from "@olanva/db";
import { parseDuration } from "@olanva/plugin-kit";
import { allOf } from "../loop.js";
import { destinationSettings } from "../settings.js";
import type { SyncDeps } from "./sync.js";

const ROWS = 100_000;

// B113: each trait query on its schedule. A row's first column finds a profile by an identifier
// of the query's type. The rest are traits, kept as any source's are (B75). A row matching no
// profile makes nothing, so an erased person, whose identifiers are gone, stays gone.
export async function runTraitQueries(deps: SyncDeps): Promise<number> {
  await deps.versions.refresh();
  return allOf(deps.versions.workspaces(), (ws) => queryWorkspace(deps, ws));
}

export async function queryWorkspace(deps: SyncDeps, ws: string): Promise<number> {
  let ran = 0;
  const config = deps.versions.latest(ws)?.config;
  if (!config) return 0;
  for (const [key, q] of Object.entries(config.traitQueries)) {
    if (!(await lease(deps, ws, key, parseDuration(q.every)))) continue;
    const set = (v: Partial<typeof traitQueryState.$inferInsert>) =>
      inWorkspace(deps.db, ws, (tx) =>
        tx
          .update(traitQueryState)
          .set({ ...v, leaseUntil: null })
          .where(and(eq(traitQueryState.workspaceId, ws), eq(traitQueryState.query, key))),
      );
    try {
      const d = config.destinations[q.warehouse];
      const module = d ? deps.catalogue[d.module] : undefined;
      if (!d || !module?.warehouse?.query) throw new Error(`no warehouse named ${q.warehouse} that answers queries`);
      const settings = await destinationSettings(deps, ws, module, d);
      const rows = await module.warehouse.query(q.sql, ROWS, settings, {
        fetch: deps.fetch ?? fetch,
        ...(deps.socket && { socket: deps.socket }),
        now: deps.now,
      });
      const matched = await apply(deps, ws, config, key, q.match, rows);
      await set({ lastRunAt: deps.now(), rows: rows.length, matched, lastError: null });
      ran++;
    } catch (err) {
      await set({
        lastRunAt: deps.now(),
        lastError: (err instanceof Error ? err.message : String(err)).slice(0, 1000),
      });
    }
  }
  return ran;
}

async function lease(deps: SyncDeps, ws: string, key: string, everyMs: number): Promise<boolean> {
  return inWorkspace(deps.db, ws, async (tx) => {
    await tx.insert(traitQueryState).values({ workspaceId: ws, query: key }).onConflictDoNothing();
    const got = await tx
      .update(traitQueryState)
      .set({ leaseUntil: sql`now() + interval '10 minutes'` })
      .where(
        and(
          eq(traitQueryState.workspaceId, ws),
          eq(traitQueryState.query, key),
          sql`(${traitQueryState.leaseUntil} is null or ${traitQueryState.leaseUntil} < now())`,
          sql`(${traitQueryState.lastRunAt} is null or ${traitQueryState.lastRunAt} <= ${new Date(deps.now().getTime() - everyMs)})`,
        ),
      )
      .returning({ ws: traitQueryState.workspaceId });
    return got.length > 0;
  });
}

const json = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : typeof v === "bigint" ? Number(v) : v);

async function apply(
  deps: SyncDeps,
  ws: string,
  config: Config,
  key: string,
  type: string,
  rows: Record<string, unknown>[],
): Promise<number> {
  const rules = identityRules(config);
  const source = `query:${key}`;
  const at = deps.now();
  let matched = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const page = rows.slice(i, i + 1000).flatMap((r) => {
      const [first, ...rest] = Object.entries(r);
      const id =
        first && first[1] !== null && first[1] !== undefined
          ? normaliseId(type, String(first[1]), undefined)
          : undefined;
      return id
        ? [{ id, values: rest.filter(([, v]) => v !== null && v !== undefined).map(([n, v]) => [n, json(v)] as const) }]
        : [];
    });
    if (!page.length) continue;
    await inWorkspace(deps.db, ws, async (tx) => {
      const found = await tx
        .select({ value: identifiers.value, profileId: identifiers.profileId })
        .from(identifiers)
        .where(
          and(
            eq(identifiers.workspaceId, ws),
            eq(identifiers.type, type),
            inArray(
              identifiers.value,
              page.map((p) => p.id),
            ),
          ),
        );
      const owner = new Map(found.map((f) => [f.value, f.profileId]));
      for (const row of page) {
        const profile = owner.get(row.id);
        if (!profile) continue;
        matched++;
        let changed = false;
        for (const [name, value] of row.values) {
          const [cur] = await tx
            .select()
            .from(traits)
            .where(and(eq(traits.workspaceId, ws), eq(traits.profileId, profile), eq(traits.name, name)))
            .for("update");
          if (cur && JSON.stringify(cur.value) === JSON.stringify(value)) continue;
          if (cur && rules.standing(name, source) > rules.standing(name, cur.source)) continue;
          await tx
            .insert(traits)
            .values({ workspaceId: ws, profileId: profile, name, value: value as object, source, at })
            .onConflictDoUpdate({
              target: [traits.workspaceId, traits.profileId, traits.name],
              set: { value: value as object, source, at },
            });
          changed = true;
        }
        // For the warehouse's profiles table (B104).
        if (changed)
          await tx
            .update(profiles)
            .set({ updatedAt: sql`now()` })
            .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, profile)));
      }
    });
  }
  return matched;
}
