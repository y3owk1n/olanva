import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { inWorkspace, ingestDedup, ingestQueue, rawOutbox, sources, workspaces } from "@olanva/db";
import { freshDatabase, seedSource, type TestDatabase } from "@olanva/testkit";
import { createIngest } from "../src/app.js";

let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

test("B140 a workspace sees and writes only its own rows", async () => {
  const a = await seedSource(t.db, "browser", ["https://a.example"]);
  const b = await seedSource(t.db, "browser", ["https://b.example"]);
  const app = createIngest(t.db);
  for (const [s, origin] of [
    [a, "https://a.example"],
    [b, "https://b.example"],
  ] as const) {
    const res = await app.request("/v1/batch", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        writeKey: s.writeKey,
        batch: [{ type: "track", event: "Order Completed", anonymousId: "a1", messageId: "m1" }],
      }),
    });
    expect(res.status).toBe(200);
  }

  // Unfiltered reads inside workspace a return a's rows only.
  const seen = await inWorkspace(t.db, a.workspaceId, async (tx) => ({
    workspaces: await tx.select().from(workspaces),
    sources: await tx.select().from(sources),
    queue: await tx.select().from(ingestQueue),
    outbox: await tx.select().from(rawOutbox),
    dedup: await tx.select().from(ingestDedup),
  }));
  expect(seen.workspaces.map((r) => r.id)).toEqual([a.workspaceId]);
  for (const rows of [seen.sources, seen.queue, seen.outbox, seen.dedup]) {
    expect(rows.length).toBe(1);
    expect(rows[0]!.workspaceId).toBe(a.workspaceId);
  }

  // Writing a row for b from inside a is refused.
  await expect(
    inWorkspace(t.db, a.workspaceId, (tx) =>
      tx.insert(sources).values({ workspaceId: b.workspaceId, name: "x", type: "server", writeKey: "wk_cross" }),
    ),
  ).rejects.toThrow();

  // Every table that carries workspace_id forces a policy, so a new one cannot skip it.
  const unguarded = await t.db.execute<{ relname: string }>(sql`
    select c.relname from pg_class c
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'workspace_id'
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    where c.relkind = 'r'
      and not (c.relrowsecurity and c.relforcerowsecurity and exists (select 1 from pg_policy p where p.polrelid = c.oid))`);
  expect(unguarded.rows).toEqual([]);
});
