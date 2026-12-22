import { afterAll, beforeAll, expect, test } from "vitest";
import { asSystem, ingestQueue } from "@olanva/db";
import { freshDatabase, seedSource, type TestDatabase } from "@olanva/testkit";
import { createIngest } from "../src/app.js";

let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

function post(app: ReturnType<typeof createIngest>, body: unknown) {
  return app.request("/v1/batch", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://shop.example" },
    body: JSON.stringify(body),
  });
}

test("B1 a valid batch is queued before 200, a batch with an invalid event is rejected whole", async () => {
  const { writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);

  const ok = await post(app, {
    writeKey,
    batch: [
      { type: "track", event: "Order Completed", anonymousId: "a1", messageId: "m1", properties: { total: 10 } },
      { type: "identify", userId: "u1", messageId: "m2", traits: { plan: "pro" } },
    ],
  });
  expect(ok.status).toBe(200);
  const queued = await asSystem(t.db, (tx) => tx.select().from(ingestQueue));
  expect(queued.map((r) => r.eventId).sort()).toEqual(["m1", "m2"]);

  const bad = await post(app, {
    writeKey,
    batch: [
      { type: "track", event: "Product Viewed", anonymousId: "a1", messageId: "m3" },
      { type: "track", anonymousId: "a1", messageId: "m4" },
    ],
  });
  expect(bad.status).toBe(400);
  expect(await bad.json()).toMatchObject({ index: 1 });
  expect(await asSystem(t.db, (tx) => tx.$count(ingestQueue))).toBe(2);
});

test("B303 a source that sends more than its share is told when to try again, and others aren't held up", async () => {
  const [busy, calm] = [await seedSource(t.db, "browser", ["https://shop.example"]), await seedSource(t.db, "browser", ["https://shop.example"])];
  // Two a second, so twenty saved up.
  const app = createIngest(t.db, { perSource: 2 });
  const send = (writeKey: string, n: number) => post(app, { writeKey, batch: Array.from({ length: n }, () => ({ type: "track", event: "Product Viewed", anonymousId: "a1" })) });
  expect((await send(busy.writeKey, 20)).status).toBe(200);
  const over = await send(busy.writeKey, 10);
  expect(over.status).toBe(429);
  expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(4);
  expect((await send(calm.writeKey, 10)).status).toBe(200);
  // What a page says of its own deliveries counts too.
  const receipts = Array.from({ length: 10 }, (_, i) => ({ eventId: `r${i}`, destination: "meta", outcome: "fired" }));
  expect((await app.request("/v1/receipts", { method: "POST", headers: { origin: "https://shop.example" }, body: JSON.stringify({ writeKey: busy.writeKey, receipts }) })).status).toBe(429);
});
