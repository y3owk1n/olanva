import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApi, Tail } from "@fluxwren/api";
import { createAuth } from "@fluxwren/auth";
import { apiKeys, asSystem, hashSecret, members, newApiKey } from "@fluxwren/db";
import { catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { fakeVendor, freshDatabase, seedSource, via, type TestDatabase } from "@fluxwren/testkit";
import { routeBatch, VersionCache } from "@fluxwren/worker";

const bin = fileURLToPath(new URL("../dist/main.js", import.meta.url));
let t: TestDatabase;
beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

function doctor(env: Record<string, string>) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
    execFile("node", [bin, "doctor"], { env: { ...process.env, ...env } }, (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr })),
  );
}

test("B173 fluxwren doctor checks the checklist and exits non-zero naming each failing item", async () => {
  const auth = createAuth({ pool: t.db.$client, secret: "s".repeat(32), baseURL: "http://console.test" });
  const tail = new Tail(t.db);
  const vendor = await fakeVendor();
  const app = createApi({ db: t.db, auth, catalogue, secretKey: Buffer.alloc(32), publicUrl: "http://console.test", now: () => new Date(), tail, fetch: via(vendor) });
  const server = serve({ fetch: app.fetch, port: 0 });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const web = await seedSource(t.db, "browser", ["https://shop.example"], undefined, "web");
  const api = await seedSource(t.db, "server", [], web.workspaceId, "api");
  const { user } = await auth.api.createUser({ body: { email: "dev@shop.example", password: "p".repeat(16), name: "Dev" } });
  const key = newApiKey();
  await asSystem(t.db, async (tx) => {
    await tx.insert(members).values({ workspaceId: web.workspaceId, userId: user.id, role: "marketer" });
    await tx.insert(apiKeys).values({ workspaceId: web.workspaceId, userId: user.id, name: "cli", hash: hashSecret(key), last4: key.slice(-4), createdAt: new Date() });
  });
  const env = { FLUXWREN_API_URL: base, FLUXWREN_API_KEY: key };

  const first = await doctor(env);
  expect(first.code).toBe(1);
  expect(first.stderr).toContain("failing: page, identity, consent, server, standard, pair, tested, published");
  expect(first.stdout).toContain("FAIL  Page events arrive through the site's own path");

  const ingest = createIngest(t.db);
  // A consent banner's answer, then the page's events under the id it set.
  const answer = await ingest.request("/v1/consent", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({ writeKey: web.writeKey, purposes: ["analytics"], signals: { cmp: "api" } }),
  });
  const cookie = answer.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const { anonymousId } = (await answer.json()) as { anonymousId: string };
  const context = { consent: { purposes: ["analytics"], signals: { cmp: "api" } } };
  await ingest.request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example", "sec-fetch-site": "same-origin", cookie },
    body: JSON.stringify({ writeKey: web.writeKey, batch: [{ type: "page", messageId: "p1", anonymousId, context }, { type: "track", event: "Order Completed", messageId: "o1", anonymousId, context }] }),
  });
  await ingest.request("/v1/batch", {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
    body: JSON.stringify({ batch: [{ type: "track", event: "Order Completed", messageId: "o1", userId: "u1", properties: { revenue: 5, currency: "USD" }, context: { ip: "203.0.113.9", userAgent: "UA" } }] }),
  });
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}/api/v1/w/${web.workspaceId}${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  await call("PUT", "/connections/meta-main", { module: "meta", secrets: { accessToken: "EAAB".padEnd(30, "x") } });
  const meta = { module: "meta", settings: { pixelId: "1234567890" }, connection: "meta-main" };
  await call("PUT", "/draft", { revision: 0, config: { v: 1, consent: { adapter: { adapter: "api" } }, destinations: { hook: { module: "webhook", settings: { url: "https://h.example/in" } }, meta } } });
  const versions = new VersionCache(t.db);
  await versions.refresh();
  await routeBatch({ db: t.db, versions, catalogue, now: () => new Date() });
  // A test send Meta takes.
  expect((await (await call("POST", "/destinations/meta/test", { code: "TEST1" })).json()).ok).toBe(true);
  await call("POST", "/publish");

  const second = await doctor(env);
  expect(second.code).toBe(0);
  expect(second.stdout).not.toContain("FAIL");
  server.close();
  await vendor.close();
  await tail.close();
});
