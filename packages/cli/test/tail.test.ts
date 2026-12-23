import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIngest } from "@olanva/ingest";
import { freshDatabase, seedSource, type TestDatabase } from "@olanva/testkit";

const bin = fileURLToPath(new URL("../dist/main.js", import.meta.url));
let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

test("B12 tail prints accepted events, filtered by source, event name or identifier", async () => {
  const { writeKey, sourceId } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const other = await seedSource(t.db, "browser", ["https://shop.example"]);
  const proc = spawn(
    "node",
    [bin, "tail", "--json", "--source", sourceId, "--event", "Order Completed", "--id", "a1"],
    {
      env: { ...process.env, DATABASE_URL: t.url },
    },
  );
  const lines = createInterface({ input: proc.stdout });
  const printed: Record<string, unknown>[] = [];
  lines.on("line", (l) => printed.push(JSON.parse(l) as Record<string, unknown>));
  await once(proc.stderr, "data");

  const app = createIngest(t.db);
  const send = (key: string, batch: unknown[]) =>
    app.request("/v1/batch", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: key, batch }),
    });
  await send(writeKey, [
    { type: "track", event: "Order Completed", anonymousId: "a1", messageId: "m1" },
    { type: "track", event: "Order Completed", anonymousId: "a2", messageId: "m2" },
    { type: "track", event: "Product Viewed", anonymousId: "a1", messageId: "m3" },
  ]);
  await send(other.writeKey, [{ type: "track", event: "Order Completed", anonymousId: "a1", messageId: "m4" }]);
  await send(writeKey, [{ type: "track", event: "Order Completed", userId: "u9", anonymousId: "a1", messageId: "m5" }]);

  await expect.poll(() => printed.length).toBe(2);
  proc.kill("SIGINT");
  await once(proc, "exit");
  expect(printed.map((e) => e["id"])).toEqual(["m1", "m5"]);
});
