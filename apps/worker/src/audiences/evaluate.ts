import { membersSql } from "@olanva/people";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { audienceMembers, audienceState, inWorkspace, type Db } from "@olanva/db";
import { reportingCurrency } from "@olanva/insights";
import { allOf } from "../loop.js";
import type { Clock } from "../routing/clock.js";
import type { VersionCache } from "../routing/versions.js";

export type EvaluateDeps = { db: Db; versions: VersionCache; now: Clock };

// Every 5 minutes, which catches a new event within B110's 15 and a window running out within its hour.
export const EVALUATE_EVERY_MS = 5 * 60_000;

// D25, B110: each published audience's members, recomputed in full. Joiners get joined_at,
// leavers left_at. An audience no longer published loses its members.
export async function evaluateAudiences(deps: EvaluateDeps): Promise<number> {
  await deps.versions.refresh();
  return allOf(deps.versions.workspaces(), (ws) => evaluateWorkspace(deps, ws));
}

export async function evaluateWorkspace(deps: EvaluateDeps, ws: string): Promise<number> {
  let done = 0;
  const config = deps.versions.latest(ws)?.config;
  if (!config) return 0;
  const keys = Object.keys(config.audiences);
  await inWorkspace(deps.db, ws, async (tx) => {
    const gone = keys.length ? notInArray(audienceMembers.audience, keys) : sql`true`;
    await tx.delete(audienceMembers).where(and(eq(audienceMembers.workspaceId, ws), gone));
    await tx
      .delete(audienceState)
      .where(
        and(eq(audienceState.workspaceId, ws), keys.length ? notInArray(audienceState.audience, keys) : sql`true`),
      );
  });
  if (!keys.length) return 0;
  const { currency } = await inWorkspace(deps.db, ws, (tx) => reportingCurrency(tx, ws));
  for (const key of keys.sort()) {
    const now = deps.now();
    const ctx = { ws, now, audiences: config.audiences, currency };
    try {
      const ran = await inWorkspace(deps.db, ws, async (tx) => {
        await tx.insert(audienceState).values({ workspaceId: ws, audience: key }).onConflictDoNothing();
        // Taken by one worker at a time, and only once its interval has passed.
        const [due] = await tx
          .execute(
            sql`select 1 from ${audienceState} where workspace_id = ${ws} and audience = ${key}
            and (evaluated_at is null or evaluated_at <= ${new Date(now.getTime() - EVALUATE_EVERY_MS)}) for update skip locked`,
          )
          .then((r) => r.rows);
        if (!due) return false;
        await tx.execute(sql`set local statement_timeout = '120s'`);
        await tx.execute(sql`create temporary table now_members (id uuid primary key) on commit drop`);
        await tx.execute(sql`insert into now_members ${membersSql(config.audiences[key]!.rule, ctx)}`);
        await tx.execute(sql`insert into audience_members (workspace_id, audience, profile_id, joined_at)
          select ${ws}, ${key}, id, ${now} from now_members
          on conflict (workspace_id, audience, profile_id) do update set joined_at = excluded.joined_at, left_at = null
          where audience_members.left_at is not null`);
        await tx.execute(sql`update audience_members set left_at = ${now}
          where workspace_id = ${ws} and audience = ${key} and left_at is null and profile_id not in (select id from now_members)`);
        const [{ size }] = (await tx.execute<{ size: number }>(sql`select count(*)::int as size from now_members`))
          .rows as [{ size: number }];
        await tx
          .update(audienceState)
          .set({ evaluatedAt: now, size, lastError: null })
          .where(and(eq(audienceState.workspaceId, ws), eq(audienceState.audience, key)));
        return true;
      });
      if (ran) done++;
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
      // Tried again after the interval, as a slow rule would otherwise run every minute. The
      // console shows the error in place of the size.
      await inWorkspace(deps.db, ws, (tx) =>
        tx
          .update(audienceState)
          .set({ lastError: message, evaluatedAt: now })
          .where(and(eq(audienceState.workspaceId, ws), eq(audienceState.audience, key))),
      );
    }
  }
  return done;
}
