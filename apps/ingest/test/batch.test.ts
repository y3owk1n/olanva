import { afterAll, beforeAll, expect, test } from "vitest";
import { asSystem, ingestQueue } from "@fluxwren/db";
import { freshDatabase, seedSource, type TestDatabase } from "@fluxwren/testkit";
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
