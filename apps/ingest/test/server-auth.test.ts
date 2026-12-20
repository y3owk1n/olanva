import { afterAll, beforeAll, expect, test } from "vitest";
import { asSystem, sources } from "@fluxwren/db";
import { freshDatabase, seedSource, type TestDatabase } from "@fluxwren/testkit";
import { eq } from "drizzle-orm";
import { createIngest } from "../src/app.js";

let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

test("B25 a server source request without a valid secret returns 401", async () => {
  const { writeKey, secret, sourceId } = await seedSource(t.db, "server");
  const app = createIngest(t.db);
  const send = (password?: string) =>
    app.request("/v1/batch", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(password === undefined ? {} : { authorization: `Basic ${btoa(`${writeKey}:${password}`)}` }),
      },
      body: JSON.stringify({ writeKey, batch: [{ type: "track", event: "Order Completed", userId: "u1" }] }),
    });

  expect((await send()).status).toBe(401);
  expect((await send("")).status).toBe(401);
  expect((await send("sk_wrong")).status).toBe(401);
  expect((await send(secret)).status).toBe(200);

  // A source set to auth writeKey takes the key alone (D3).
  await asSystem(t.db, (tx) => tx.update(sources).set({ auth: "writeKey" }).where(eq(sources.id, sourceId)));
  expect((await send()).status).toBe(200);
});
