import { afterAll, beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { asSystem, cspReports, ingestQueue, sources } from "@olanva/db";
import { sourceOf, startIntake } from "@olanva/intake";
import { freshDatabase, seedConfig, seedSource, type TestDatabase } from "@olanva/testkit";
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

test("B229 on a source's collect host its own sites get CORS and cookies for the parent domain, and the path is unchanged", async () => {
  const { writeKey, workspaceId, sourceId } = await seedSource(t.db, "browser", ["https://www.shop.example"]);
  await asSystem(t.db, (tx) =>
    tx.update(sources).set({ collectHost: "collect.shop.example" }).where(eq(sources.id, sourceId)),
  );
  await seedConfig(
    t.db,
    workspaceId,
    1,
    { v: 1, consent: { purposes: ["analytics"], adapter: { adapter: "api" } }, identity: { purpose: "analytics" } },
    new Date(Date.now() - 1000),
  );
  const app = createIngest(t.db);
  const consent = (host: string, origin: string) =>
    app.request("/v1/consent", {
      method: "POST",
      headers: { host, origin, "content-type": "text/plain" },
      body: JSON.stringify({ writeKey, purposes: ["analytics"] }),
    });

  const there = await consent("collect.shop.example", "https://www.shop.example");
  expect(there.status).toBe(200);
  expect(there.headers.get("access-control-allow-origin")).toBe("https://www.shop.example");
  expect(there.headers.get("access-control-allow-credentials")).toBe("true");
  const set = there.headers.getSetCookie();
  expect(set.map((c) => c.split("=")[0])).toEqual(["ol_consent", "ol_id"]);
  for (const c of set) expect(c).toMatch(/; Domain=shop\.example$/);

  // The tagger sends JSON with a secret, so the browser asks first.
  const asked = await app.request("/v1/tagger/rules", {
    method: "OPTIONS",
    headers: { host: "collect.shop.example", origin: "https://www.shop.example" },
  });
  expect(asked.status).toBe(204);
  expect(asked.headers.get("access-control-allow-headers")).toBe("content-type, authorization");

  // Through the site's own path nothing changes.
  const path = await consent("www.shop.example", "https://www.shop.example");
  expect(path.headers.get("access-control-allow-origin")).toBeNull();
  for (const c of path.headers.getSetCookie()) expect(c).not.toContain("Domain=");
});

test("B133 a blocked host is kept only when its destination uses it, and made up ones can't fill the list", async () => {
  const { writeKey, workspaceId } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const config = {
    v: 1,
    destinations: {
      ga4: {
        module: "ga4",
        settings: { measurementId: "G-ABC123", apiSecret: "secret-123456" },
        events: { "*": { path: "browser" } },
      },
    },
  };
  await seedConfig(t.db, workspaceId, 1, config, new Date(Date.now() - 1000));
  const app = createIngest(t.db);
  const report = (destination: string, hosts: string[]) =>
    app.request("/v1/receipts", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({
        writeKey,
        receipts: [],
        csp: hosts.map((host) => ({ destination, host, directive: "connect-src" })),
      }),
    });
  const kept = async () =>
    (await asSystem(t.db, (tx) => tx.select().from(cspReports))).filter((r) => r.workspaceId === workspaceId);
  expect((await report("ga4", ["evil.example", "region1.google-analytics.com"])).status).toBe(200);
  await report("nobody", ["region1.google-analytics.com"]);
  expect((await kept()).map((r) => r.host)).toEqual(["region1.google-analytics.com"]);
  for (const n of [1, 2])
    await report(
      "ga4",
      Array.from({ length: 50 }, (_, i) => `x${n}-${i}.google-analytics.com`),
    );
  expect(await kept()).toHaveLength(50);
  // One already there is still counted.
  await report("ga4", ["region1.google-analytics.com"]);
  expect((await kept()).find((r) => r.host.startsWith("region1"))!.count).toBe(2);
});

test("B395 what can't be kept is refused in words, by itself, and a zero character never fails a request", async () => {
  const { writeKey, workspaceId } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);
  const send = (path: string, body: string) =>
    app.request(path, { method: "POST", headers: { origin: "https://shop.example" }, body });
  const deep = JSON.parse(`${'{"a":'.repeat(3000)}1${"}".repeat(3000)}`) as object;
  const event = (messageId: string, properties: object) => ({
    type: "track",
    event: "E",
    anonymousId: "a",
    messageId,
    properties,
  });
  const bad = await send("/v1/batch", JSON.stringify({ writeKey, batch: [event("good", {}), event("deep", deep)] }));
  expect(bad.status).toBe(400);
  // So the tag drops that one and sends the rest (B15).
  expect(await bad.json()).toEqual({ error: "event nested too deep", index: 1 });
  expect((await send("/v1/batch", JSON.stringify({ writeKey, batch: [event("z", { a: "x\0" })] }))).status).toBe(200);
  expect((await send("/v1/batch", JSON.stringify({ writeKey: "a\0", batch: [event("k", {})] }))).status).toBe(401);
  const receipt = { eventId: "a\0", destination: "ga4", outcome: "fired" };
  expect((await send("/v1/receipts", JSON.stringify({ writeKey, receipts: [receipt] }))).status).toBe(400);
  const consent = (signals: object) => send("/v1/consent", JSON.stringify({ writeKey, purposes: [], signals }));
  expect((await consent({ x: "a\0" })).status).toBe(200);
  expect((await consent(deep)).status).toBe(400);
  const rows = await asSystem(t.db, (tx) =>
    tx.select().from(ingestQueue).where(eq(ingestQueue.workspaceId, workspaceId)),
  );
  expect(rows.map((r) => r.eventId)).toEqual(["z"]);
});

test("B397 a made-up write key too long to be one is refused, and nothing of it is remembered", async () => {
  const intake = startIntake(t.db, { cacheMs: 60_000 });
  expect(await sourceOf(intake, "k".repeat(400_000))).toBeUndefined();
  expect(intake.sources.size).toBe(0);
  const { writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  expect((await sourceOf(intake, writeKey))?.writeKey).toBe(writeKey);
  const res = await createIngest(t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({ writeKey: "k".repeat(400_000), batch: [{ type: "page", anonymousId: "a" }] }),
  });
  expect(res.status).toBe(401);
});
