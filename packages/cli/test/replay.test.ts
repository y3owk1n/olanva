import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApi, Tail } from "@olanva/api";
import { createAuth } from "@olanva/auth";
import { apiKeys, asSystem, hashSecret, members, newApiKey } from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, freshDatabase, seedSource, type FakeVendor, type TestDatabase } from "@olanva/testkit";
import { deliverDue, routeBatch, runReplay, VersionCache } from "@olanva/worker";

const bin = fileURLToPath(new URL("../dist/main.js", import.meta.url));
let t: TestDatabase;
let vendor: FakeVendor;
beforeAll(async () => {
  t = await freshDatabase();
  vendor = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await t.drop();
});

test("B36 olanva replay resends dead deliveries through the admin API and prints the report", async () => {
  const auth = createAuth({ pool: t.db.$client, secret: "s".repeat(32), baseURL: "http://console.test" });
  const app = createApi({
    db: t.db,
    auth,
    catalogue,
    secretKey: Buffer.alloc(32),
    publicUrl: "http://console.test",
    now: () => new Date(),
    tail: new Tail(t.db),
  });
  const server = serve({ fetch: app.fetch, port: 0 });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const web = await seedSource(t.db, "browser", ["https://shop.example"], undefined, "web");
  const { user } = await auth.api.createUser({
    body: { email: "mia@shop.example", password: "p".repeat(16), name: "Mia" },
  });
  const key = newApiKey();
  await asSystem(t.db, async (tx) => {
    await tx.insert(members).values({ workspaceId: web.workspaceId, userId: user.id, role: "marketer" });
    await tx.insert(apiKeys).values({
      workspaceId: web.workspaceId,
      userId: user.id,
      name: "cli",
      hash: hashSecret(key),
      last4: key.slice(-4),
      createdAt: new Date(),
    });
  });
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}/api/v1/w/${web.workspaceId}${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  await call("PUT", "/draft", {
    revision: 0,
    config: { v: 1, destinations: { hook: { module: "webhook", settings: { url: vendor.url } } } },
  });
  expect((await call("POST", "/publish")).status).toBe(200);

  const versions = new VersionCache(t.db);
  await versions.refresh();
  const deps = { db: t.db, versions, catalogue, now: () => new Date(), secretKey: Buffer.alloc(32) };
  await createIngest(t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [{ type: "track", event: "Lead Created", messageId: "lead-1", anonymousId: "a1" }],
    }),
  });
  await routeBatch(deps);
  vendor.respond({ status: 400 });
  await deliverDue(deps);

  const out = new Promise<string>((resolve, reject) =>
    execFile(
      "node",
      [bin, "replay", "--destination", "hook", "--dead", "--json"],
      { env: { ...process.env, OLANVA_API_URL: base, OLANVA_API_KEY: key } },
      (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout)),
    ),
  );
  let done = false;
  void out.finally(() => (done = true));
  while (!done) {
    await runReplay(deps);
    await deliverDue(deps);
    await new Promise((r) => setTimeout(r, 100));
  }
  expect(JSON.parse(await out)).toMatchObject({ resent: 1, alreadySent: 0, tooOld: { count: 0 } });
  expect(vendor.requests.map((r) => r.body.batch[0].messageId)).toEqual(["lead-1", "lead-1"]);
  server.close();
});
