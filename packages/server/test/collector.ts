import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { asc } from "drizzle-orm";
import { asSystem, ingestQueue } from "@fluxwren/db";
import { createIngest } from "@fluxwren/ingest";
import { freshDatabase, seedSource } from "@fluxwren/testkit";

// A real collector on a local port, with one server source.
export async function startCollector() {
  const t = await freshDatabase();
  const server = serve({ fetch: createIngest(t.db).fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => server.once("listening", r));
  const source = await seedSource(t.db, "server");
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ...source,
    t,
    queued: async () =>
      (await asSystem(t.db, (tx) => tx.select().from(ingestQueue).orderBy(asc(ingestQueue.id)))).map(
        (r) => r.body as Record<string, any>,
      ),
    close: async () => {
      await new Promise((r) => server.close(r));
      await t.drop();
    },
  };
}
