import { afterAll, beforeAll, expect, test } from "vitest";
import { freshDatabase, seedSource, type TestDatabase } from "@fluxwren/testkit";
import { createIngest } from "../src/app.js";

let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

test("B3 a browser source rejects an Origin outside its list with 403", async () => {
  const { writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);
  const send = (origin?: string) =>
    app.request("/v1/batch", {
      method: "POST",
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
      body: JSON.stringify({ writeKey, batch: [{ type: "page", anonymousId: "a1" }] }),
    });

  expect((await send("https://shop.example")).status).toBe(200);
  expect((await send("https://evil.example")).status).toBe(403);
  expect((await send()).status).toBe(403);
});
