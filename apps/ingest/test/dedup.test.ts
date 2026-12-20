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

test("B7 an event id already accepted from the source is accepted and not queued again", async () => {
  const { writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);
  const send = (batch: unknown[]) =>
    app.request("/v1/batch", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://shop.example" },
      body: JSON.stringify({ writeKey, batch }),
    });
  const event = { type: "track", event: "Order Completed", anonymousId: "a1", messageId: "m1" };

  expect((await send([event, event])).status).toBe(200);
  expect((await send([event, { ...event, messageId: "m2" }])).status).toBe(200);

  const queued = await asSystem(t.db, (tx) => tx.select().from(ingestQueue));
  expect(queued.map((r) => r.eventId).sort()).toEqual(["m1", "m2"]);
});
