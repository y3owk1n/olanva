import { afterAll, beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { asSystem, sources } from "@olanva/db";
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
