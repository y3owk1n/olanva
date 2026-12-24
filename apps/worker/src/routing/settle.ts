import { and, between, eq, inArray, max, min, sql } from "drizzle-orm";
import { asSystem, deliveries } from "@olanva/db";
import { allOf } from "../loop.js";
import { destinationSettings } from "../settings.js";
import type { DeliverDeps } from "./deliver.js";

// B367: some vendors take a request and say later what they threw away. Each is asked from half an hour
// after it was sent until it knows, for a day.
const FROM = 30 * 60_000;
const UNTIL = 25 * 3_600_000;
const EVERY = 30 * 60_000;
const asked = new Map<string, number>();

export async function settleRequests(deps: DeliverDeps): Promise<void> {
  await allOf(deps.versions.workspaces(), (ws) => settleWorkspace(deps, ws));
}

export async function settleWorkspace(deps: DeliverDeps, ws: string): Promise<void> {
  const now = deps.now();
  for (const [k, at] of asked) if (now.getTime() - at > UNTIL) asked.delete(k);
  for (const [destination, d] of Object.entries(deps.versions.latest(ws)?.config.destinations ?? {})) {
    const module = deps.catalogue[d.module];
    if (!d.enabled || !module?.server?.settle) continue;
    const mine = and(
      eq(deliveries.workspaceId, ws),
      eq(deliveries.destination, destination),
      eq(deliveries.status, "sent"),
      sql`${deliveries.createdAt} > ${new Date(now.getTime() - 4 * 86_400_000)}`,
      sql`${deliveries.updatedAt} between ${new Date(now.getTime() - UNTIL)} and ${new Date(now.getTime() - FROM)}`,
      sql`${deliveries.response} ? 'requestId'`,
      sql`not ${deliveries.response} ? 'settled'`,
    );
    const waiting = await asSystem(deps.db, (tx) =>
      tx
        // Its first and last row, so what became of it is written without looking through them all again.
        .select({
          id: sql<string>`${deliveries.response}->>'requestId'`,
          first: min(deliveries.id),
          last: max(deliveries.id),
        })
        .from(deliveries)
        .where(mine)
        .groupBy(sql`1`)
        .orderBy(sql`min(${deliveries.updatedAt})`),
    );
    const due = waiting.filter((r) => now.getTime() - (asked.get(r.id) ?? 0) >= EVERY);
    if (!due.length) continue;
    try {
      const settings = await destinationSettings(deps, ws, module, d);
      for (const { id, first, last } of due) {
        asked.set(id, now.getTime());
        const bad = await module.server.settle(id, settings, {
          fetch: deps.fetch ?? fetch,
          now: deps.now,
          signal: AbortSignal.timeout(30_000),
        });
        if (!bad) continue;
        const its = and(mine, between(deliveries.id, first!, last!), sql`${deliveries.response}->>'requestId' = ${id}`);
        await asSystem(deps.db, async (tx) => {
          for (const why of new Set(bad.values())) {
            const places = [...bad].filter(([, w]) => w === why).map(([i]) => i);
            await tx
              .update(deliveries)
              .set({ status: "dead", lastError: { message: why }, updatedAt: now })
              .where(and(its, inArray(sql`(${deliveries.response}->>'at')::int`, places)));
          }
          await tx
            .update(deliveries)
            .set({ response: sql`${deliveries.response} || '{"settled": true}'::jsonb` })
            .where(its);
        });
      }
    } catch (err) {
      process.stderr.write(
        `what ${module.title} did with its events is not known: ${err instanceof Error ? err.message : String(err)}\n`,
      );
    }
  }
}
