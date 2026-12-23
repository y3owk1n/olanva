import type { Overview } from "@olanva/api-types";
import { answer } from "./context.js";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { access, alerts, asSystem, plugins, sources } from "@olanva/db";
import { toolsOf } from "@olanva/plugins";
import type { ApiDeps, Env } from "./context.js";
import { draftView } from "./drafts.js";
import { published } from "./published.js";

const HOUR = 3_600_000;

// B243: the user's workspaces at a glance: the last day by the hour, what is wrong, and the
// tools each one uses.
export function overviewRoutes(deps: ApiDeps) {
  const api = new Hono<Env>();
  api.get("/overview", async (c) => {
    const a = c.get("actor");
    const now = deps.now();
    const since = new Date(now.getTime() - 24 * HOUR).toISOString();
    const out = await asSystem(deps.db, async (tx) => {
      // B142: only the ones they belong to, and with an API key only its own.
      const ids = (await tx.select({ id: access.workspaceId }).from(access).where(eq(access.userId, a.userId)))
        .map((m) => m.id)
        .filter((id) => !a.keyWorkspace || id === a.keyWorkspace);
      if (ids.length === 0) return [];
      const mine = sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const hours = (
        await tx.execute<{ ws: string; h: number; n: number }>(sql`
          select workspace_id as ws, greatest(0, least(23, floor(extract(epoch from (${now.toISOString()}::timestamptz - received_at)) / 3600)))::int as h, count(*)::int as n
          from events where workspace_id in (${mine}) and received_at > ${since} group by 1, 2`)
      ).rows;
      const last = (
        await tx.execute<{ ws: string; at: string | null }>(sql`
          select w.id as ws, (select max(received_at) from events e where e.workspace_id = w.id) as at from workspaces w where w.id in (${mine})`)
      ).rows;
      const failed = (
        await tx.execute<{ ws: string; destination: string; n: number }>(sql`
          select workspace_id as ws, destination, count(*)::int as n from deliveries
          where workspace_id in (${mine}) and created_at > ${since} and status in ('dead', 'failed') group by 1, 2`)
      ).rows;
      const open = await tx
        .select({ ws: alerts.workspaceId, message: alerts.message })
        .from(alerts)
        .where(and(inArray(alerts.workspaceId, ids), isNull(alerts.closedAt)));
      const from = await tx
        .select({ ws: sources.workspaceId, id: sources.id, name: sources.name, module: sources.module })
        .from(sources)
        .where(and(inArray(sources.workspaceId, ids), isNull(sources.removedAt)));
      const titles = new Map(
        (await tx.select({ package: plugins.package, modules: plugins.modules }).from(plugins)).flatMap((r) =>
          toolsOf(r).map((m) => [m.name, m.title] as const),
        ),
      );

      const list = [];
      for (const id of ids) {
        const { config } = await published(tx, id);
        const destinations = Object.entries(config.destinations).map(([name, d]) => ({
          name,
          module: d.module,
          title: deps.catalogue[d.module]?.title ?? titles.get(d.module) ?? d.module,
          enabled: d.enabled,
          stopped: !deps.catalogue[d.module],
        }));
        const byHour = Array.from({ length: 24 }, (_, i) => hours.find((r) => r.ws === id && r.h === 23 - i)?.n ?? 0);
        list.push({
          id,
          // Oldest hour first.
          hours: byHour,
          events: byHour.reduce((x, y) => x + y, 0),
          lastEventAt: last.find((r) => r.ws === id)?.at ?? null,
          alerts: open.filter((r) => r.ws === id).map((r) => r.message),
          failed: failed
            .filter((r) => r.ws === id)
            .map((r) => ({
              name: r.destination,
              title: destinations.find((d) => d.name === r.destination)?.title ?? r.destination,
              count: r.n,
            })),
          changes: (await draftView(deps, tx, id)).changes.length,
          destinations,
          sources: from.filter((r) => r.ws === id).map(({ ws: _, ...s }) => s),
        });
      }
      return list;
    });
    return c.json(answer<{ at: string; workspaces: Overview[] }>({ at: now, workspaces: out }));
  });
  return api;
}
