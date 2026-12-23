import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { decryptSecrets } from "@olanva/config";
import { asSystem, connections, deliveries } from "@olanva/db";
import type { DeliverDeps } from "./deliver.js";

// B367: some vendors take a request and say later what they threw away. Each is asked from half an hour
// after it was sent until it knows, for a day.
const FROM = 30 * 60_000;
const UNTIL = 25 * 3_600_000;
const EVERY = 30 * 60_000;
const asked = new Map<string, number>();

export async function settleRequests(deps: DeliverDeps): Promise<void> {
  const now = deps.now();
  for (const [k, at] of asked) if (now.getTime() - at > UNTIL) asked.delete(k);
  for (const ws of deps.versions.workspaces())
    for (const [destination, d] of Object.entries(deps.versions.latest(ws)!.config.destinations)) {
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
          .selectDistinct({ id: sql<string>`${deliveries.response}->>'requestId'` })
          .from(deliveries)
          .where(mine)
          .limit(200),
      );
      const due = waiting.filter((r) => now.getTime() - (asked.get(r.id) ?? 0) >= EVERY);
      if (!due.length) continue;
      try {
        const [conn] = d.connection
          ? await asSystem(deps.db, (tx) =>
              tx
                .select()
                .from(connections)
                .where(
                  and(
                    eq(connections.workspaceId, ws),
                    eq(connections.name, d.connection!),
                    isNull(connections.deletedAt),
                  ),
                ),
            )
          : [];
        const settings = module.settings.parse({
          ...d.settings,
          ...(conn && decryptSecrets(deps.secretKey, conn.secrets)),
        });
        for (const { id } of due) {
          asked.set(id, now.getTime());
          const bad = await module.server.settle(id, settings, {
            fetch: deps.fetch ?? fetch,
            now: deps.now,
            signal: AbortSignal.timeout(30_000),
          });
          if (!bad) continue;
          const its = and(mine, sql`${deliveries.response}->>'requestId' = ${id}`);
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
