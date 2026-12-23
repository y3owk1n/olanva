import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "vitest";
import { decodeOlId } from "@olanva/cookies";
import { browserParts, catalogue } from "@olanva/destinations";
import { freshDatabase, seedConfig, seedSource, type TestDatabase } from "@olanva/testkit";
import { createIngest } from "../src/app.js";

let t: TestDatabase;
beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

const partOf = (m: string) => readFileSync(browserParts.get(m)!, "utf8").trim();
const posthog = (events?: Record<string, unknown>) => ({
  module: "posthog",
  settings: { apiKey: "phc_test" },
  ...(events ? { events } : {}),
});

test("B11 sdk.js has no destination browser code when every published destination is on the server path", async () => {
  const web = await seedSource(t.db, "browser", ["https://shop.example"]);
  const ingest = createIngest(t.db);
  await seedConfig(
    t.db,
    web.workspaceId,
    1,
    { v: 1, destinations: { ph: posthog(), hook: { module: "webhook", settings: { url: "https://h.example/in" } } } },
    new Date(),
  );
  const body = await (await ingest.request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  expect(body).not.toContain(partOf("posthog"));
  expect(body).not.toContain(partOf("mixpanel"));
});

test("B120 a published browser destination is in sdk.js right away, cached for at most 30 seconds", async () => {
  const web = await seedSource(t.db, "browser", ["https://shop.example"]);
  const ingest = createIngest(t.db);
  const get = () => ingest.request(`/v1/sdk.js?k=${web.writeKey}`);
  const before = await get();
  expect(await before.text()).not.toContain(partOf("posthog"));

  await seedConfig(
    t.db,
    web.workspaceId,
    1,
    {
      v: 1,
      destinations: { ph: posthog({ "Order Completed": { path: "both" }, "Lead Created": { path: "server" } }) },
    },
    new Date(),
  );
  const after = await get();
  expect(after.headers.get("cache-control")).toBe("public, max-age=30");
  expect(after.headers.get("etag")).not.toBe(before.headers.get("etag"));
  const body = await after.text();
  expect(body).toContain(partOf("posthog"));
  expect(body).not.toContain(partOf("mixpanel"));
  expect(body).toContain(JSON.stringify(JSON.stringify({ name: "ph", module: "posthog" })).slice(1, -3));
  expect(body).not.toContain("Lead Created");
});

test("B381 a tool's own click id is kept for a workspace that sends to it, and any other name is not", async () => {
  // As a plugin's tool is once it is loaded.
  catalogue["quora:quora"] = {
    ...catalogue["webhook"]!,
    name: "quora:quora",
    match: { clickIds: ["qclid"], cookies: [] },
  };
  const web = await seedSource(t.db, "browser", ["https://shop.example"]);
  const ingest = createIngest(t.db);
  const kept = async () => {
    const res = await ingest.request("/v1/consent", {
      method: "POST",
      headers: { origin: "https://shop.example", "content-type": "application/json" },
      body: JSON.stringify({
        writeKey: web.writeKey,
        purposes: ["analytics", "marketing"],
        signals: { answered: true },
        clickIds: { gclid: "G1", qclid: "Q1", junk: "J1" },
      }),
    });
    const id = res.headers.getSetCookie().find((c) => c.startsWith("ol_id="))!;
    return Object.keys(decodeOlId(id.slice(6).split(";")[0])!.c ?? {});
  };
  expect(await kept()).toEqual(["gclid"]);
  const quora = { module: "quora:quora", settings: { url: "https://h.example/in" }, purposes: ["marketing"] };
  await seedConfig(t.db, web.workspaceId, 1, { v: 1, destinations: { quora } }, new Date());
  expect(await kept()).toEqual(["gclid", "qclid"]);
  // The page is told to look for it.
  expect(await (await ingest.request(`/v1/sdk.js?k=${web.writeKey}`)).text()).toContain("qclid");
  delete catalogue["quora:quora"];
});
