import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApi, Tail } from "@olanva/api";
import { createAuth } from "@olanva/auth";
import { apiKeys, asSystem, hashSecret, members, newApiKey } from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { freshBucket, freshDatabase, seedSource, testS3, type TestDatabase } from "@olanva/testkit";
import { flushRawLog, routeBatch, runPrivacy, VersionCache } from "@olanva/worker";

const bin = fileURLToPath(new URL("../dist/main.js", import.meta.url));
let t: TestDatabase;
beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

test("B92 B94 olanva erase prints each destination's answer, and olanva export writes the person's file", async () => {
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
    body: { email: "pia@shop.example", password: "p".repeat(16), name: "Pia" },
  });
  const key = newApiKey();
  await asSystem(t.db, async (tx) => {
    await tx.insert(members).values({ workspaceId: web.workspaceId, userId: user.id, role: "owner" });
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
    config: { v: 1, destinations: { hook: { module: "webhook", settings: { url: "https://hooks.example/in" } } } },
  });
  expect((await call("POST", "/publish")).status).toBe(200);

  const s3 = testS3();
  const bucket = await freshBucket(s3);
  const versions = new VersionCache(t.db);
  await versions.refresh();
  const deps = { db: t.db, versions, catalogue, now: () => new Date(), secretKey: Buffer.alloc(32), s3, bucket };
  await createIngest(t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [{ type: "identify", messageId: "id-1", userId: "u-jo", traits: { email: "jo@shop.example" } }],
    }),
  });
  await routeBatch(deps);
  await flushRawLog({ db: t.db, s3, bucket, instance: "test" });

  const run = (...args: string[]) => {
    const out = new Promise<string>((resolve, reject) =>
      execFile(
        "node",
        [bin, ...args],
        { env: { ...process.env, OLANVA_API_URL: base, OLANVA_API_KEY: key } },
        (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout)),
      ),
    );
    let done = false;
    void out.finally(() => (done = true));
    return (async () => {
      while (!done) {
        await runPrivacy(deps);
        await new Promise((r) => setTimeout(r, 100));
      }
      return out;
    })();
  };

  const file = join(tmpdir(), `export-${Date.now()}.json`);
  await run("export", "--user-id", "u-jo", "--out", file);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
    traits: [{ name: "email", value: "jo@shop.example" }],
    events: [{ messageId: "id-1", traits: { email: "jo@shop.example" } }],
  });

  const erased = await run("erase", "--email", "jo@shop.example");
  expect(erased).toContain("profile ");
  expect(erased).toContain("(2 identifiers) suppressed");
  expect(erased).toContain("raw log keys deleted: 1");
  expect(erased).toContain("hook (Webhook): deletion not offered by vendor");
  server.close();
});
