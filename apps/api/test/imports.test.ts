import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@fluxwren/destinations";
import { asSystem } from "@fluxwren/db";
import { routeBatch, VersionCache } from "@fluxwren/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
const clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
});
afterAll(async () => {
  await h.close();
});

async function route() {
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  while ((await routeBatch({ db: h.t.db, versions, catalogue, now: () => clock })) > 0);
}
const queued = async (ws: string) => (await asSystem(h.t.db, (tx) => tx.execute<{ n: number }>(sql`select count(*)::int as n from ingest_queue where workspace_id = ${ws}`))).rows[0]!.n;

test("B188 a CSV import previews its first 100 rows with their issues and imports only once confirmed", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  // The plan expects a number for total.
  await mia.put(`${path}/draft`, { config: { v: 1, plan: { "Order Completed": { properties: { type: "object", properties: { total: { type: "number" } } } } } } });
  expect((await mia.post(`${path}/publish`)).status).toBe(200);
  const lines = ["Order Id,Email,Total,When,Note"];
  for (let i = 0; i < 150; i++) lines.push(`o-${i},p${i}@shop.example,${i === 3 ? "lots" : i},2026-12-0${(i % 9) + 1}T10:00:00Z,"says ""hi"", twice"`);
  lines[5] = "o-4,not-an-email,4,2026-12-01T10:00:00Z,x";
  const spec = { type: "track", event: "Order Completed", columns: { "Order Id": "id", Email: "email", Total: "property.total", When: "timestamp", Note: "property.note" }, basis: { kind: "contract", purposes: ["analytics"] } };
  const csv = lines.join("\r\n");

  const preview = await mia.post(`${path}/imports/preview`, { csv, spec });
  expect(preview.status).toBe(200);
  expect(preview.body).toMatchObject({ columns: ["Order Id", "Email", "Total", "When", "Note"], total: 150, blocked: 1 });
  expect(preview.body.rows).toHaveLength(100);
  expect(preview.body.rows[0]).toMatchObject({ line: 2, event: { type: "track", event: "Order Completed", dedupKey: "o-0", timestamp: "2026-12-01T10:00:00.000Z", properties: { total: 0, note: 'says "hi", twice' }, context: { traits: { email: "p0@shop.example" } } }, issues: [] });
  expect(preview.body.rows[4].issues).toEqual([{ column: "Email", message: '"not-an-email" is not an email address' }]);
  expect(preview.body.rows[4].event).toBeNull();
  expect(preview.body.rows[3].issues.map((i: any) => i.message).join()).toMatch(/total/);
  expect(await queued(ws)).toBe(0);

  expect((await mia.post(`${path}/imports`, { csv, spec })).status).toBe(400);
  expect(await queued(ws)).toBe(0);
  const done = await mia.post(`${path}/imports`, { csv, spec, confirmed: true, file: "orders.csv" });
  expect(done.status).toBe(200);
  expect(done.body).toMatchObject({ imported: 149, skipped: 1, problems: [{ line: 6 }] });
  expect(await queued(ws)).toBe(149);
  // The same file again makes the same event ids, which the collector drops (B7).
  await mia.post(`${path}/imports`, { csv, spec, confirmed: true });
  expect(await queued(ws)).toBe(149);
});

test("B59 a CSV import must name a consent column or a declared basis, and its consent fills only where nothing newer is known", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const csv = "email,opt in\nann@shop.example,yes\nbo@shop.example,no\n";
  const people = { type: "identify", columns: { email: "email" } };
  const refused = await mia.post(`${path}/imports/preview`, { csv, spec: people });
  expect(refused.status).toBe(400);
  expect(refused.body.error.issues).toEqual([{ path: "spec.basis", message: "Name a consent column or declare the basis these people are contacted on" }]);

  const done = await mia.post(`${path}/imports`, { csv, spec: { ...people, columns: { email: "email", "opt in": "consent.marketing" } }, confirmed: true });
  expect(done.body).toMatchObject({ imported: 2, skipped: 0 });
  await route();
  const consent = async (email: string) => (await mia.get(`${path}/profiles?email=${email}`)).body.profile.consent.marketing;
  expect(await consent("ann@shop.example")).toMatchObject({ granted: true, source: "csv-import", at: "1970-01-01T00:00:00.000Z" });
  expect(await consent("bo@shop.example")).toMatchObject({ granted: false });
  const [audit] = (await asSystem(h.t.db, (tx) => tx.execute<{ detail: any }>(sql`select detail from audit_log where workspace_id = ${ws} and action = 'import.run'`))).rows;
  expect(audit!.detail).toMatchObject({ rows: 2, skipped: 0 });
});
