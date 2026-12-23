import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApi, Tail } from "@olanva/api";
import { createAuth } from "@olanva/auth";
import { apiKeys, asSystem, hashSecret, members, newApiKey, workspaces } from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { freshDatabase, type TestDatabase } from "@olanva/testkit";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const bin = join(repo, "packages/cli/dist/main.js");
const tsc = join(repo, "node_modules/.bin/tsc");
let t: TestDatabase;
beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

const run = (cmd: string, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
    execFile(cmd, args, { env: { ...process.env, ...env } }, (err, stdout, stderr) =>
      resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    ),
  );

// A site's code against both SDKs. Every @ts-expect-error must hold, and nothing else may fail.
const SITE = `import type { Client } from "@olanva/browser";
import type { Olanva } from "@olanva/server";
declare const browser: Client;
declare const server: Olanva;
declare const req: Request;

browser.track("Order Completed", { revenue: 10, orderId: "o1", coupon: "any extra property" });
browser.track("Lead Created");
browser.track("Plan Chosen", { tier: "pro" });
// @ts-expect-error an event name the plan does not have
browser.track("Order Complete", { revenue: 10 });
// @ts-expect-error a property of the wrong type
browser.track("Order Completed", { revenue: "10" });
// @ts-expect-error a required property missing
browser.track("Order Completed", {});
// @ts-expect-error a value outside the enum
browser.track("Plan Chosen", { tier: "gold" });
// @ts-expect-error a list of the wrong items
browser.track("Order Completed", { revenue: 1, products: [{ id: 3 }] });
server.track("Order Completed", { revenue: 1 }, { userId: "u1" });
// @ts-expect-error an event name the plan does not have
server.track("Signed Up", {}, { userId: "u1" });
server.fromRequest(req).track("Lead Created");
// @ts-expect-error a property of the wrong type
server.fromRequest(req).track("Order Completed", { revenue: false });
`;

test("B62 olanva types emits types from the published plan that make track reject an unknown name or a wrong property type", async () => {
  const auth = createAuth({ pool: t.db.$client, secret: "s".repeat(32), baseURL: "http://console.test" });
  const tail = new Tail(t.db);
  const app = createApi({
    db: t.db,
    auth,
    catalogue,
    secretKey: Buffer.alloc(32),
    publicUrl: "http://console.test",
    now: () => new Date(),
    tail,
  });
  const server = serve({ fetch: app.fetch, port: 0 });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let dir: string | undefined;
  try {
    const { user } = await auth.api.createUser({
      body: { email: "dev@shop.example", password: "p".repeat(16), name: "Dev" },
    });
    const key = newApiKey();
    const ws = await asSystem(t.db, async (tx) => {
      const [w] = await tx.insert(workspaces).values({ name: "Shop" }).returning();
      await tx.insert(members).values({ workspaceId: w!.id, userId: user.id, role: "marketer" });
      await tx.insert(apiKeys).values({
        workspaceId: w!.id,
        userId: user.id,
        name: "cli",
        hash: hashSecret(key),
        last4: key.slice(-4),
        createdAt: new Date(),
      });
      return w!.id;
    });
    const env = { OLANVA_API_URL: base, OLANVA_API_KEY: key };
    const call = (method: string, path: string, body: unknown) =>
      fetch(`${base}/api/v1/w/${ws}${path}`, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    expect((await run("node", [bin, "types"], env)).stderr).toContain("nothing is published yet");
    const plan = {
      "Order Completed": {
        properties: {
          type: "object",
          properties: {
            revenue: { type: "number" },
            orderId: { type: "string" },
            products: {
              type: "array",
              items: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
            },
          },
          required: ["revenue"],
        },
      },
      "Lead Created": {},
      "Plan Chosen": {
        properties: { type: "object", properties: { tier: { enum: ["free", "pro"] } }, additionalProperties: false },
      },
      "*": { unplanned: "flag" },
    };
    expect((await call("PUT", "/draft", { revision: 0, config: { v: 1, plan } })).status).toBe(200);
    expect((await call("POST", "/publish", {})).status).toBe(200);

    dir = mkdtempSync(join(repo, "packages/cli/.types-test-"));
    const out = join(dir, "olanva-plan.d.ts");
    const made = await run("node", [bin, "types", "--out", out], env);
    expect(made.code).toBe(0);
    expect(readFileSync(out, "utf8")).toContain('"Order Completed"');
    writeFileSync(join(dir, "site.ts"), SITE);
    const paths = {
      "@olanva/browser": [join(repo, "packages/browser/dist/index.d.ts")],
      "@olanva/server": [join(repo, "packages/server/dist/index.d.ts")],
    };
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          module: "esnext",
          moduleResolution: "bundler",
          target: "es2022",
          lib: ["es2022", "dom"],
          types: [],
          skipLibCheck: true,
          paths,
        },
        files: ["site.ts", "olanva-plan.d.ts"],
      }),
    );
    const checked = await run(tsc, ["-p", join(dir, "tsconfig.json")]);
    expect(checked.stdout + checked.stderr).toBe("");
    expect(checked.code).toBe(0);

    // Without the plan file every name goes, so each @ts-expect-error is unused.
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          module: "esnext",
          moduleResolution: "bundler",
          target: "es2022",
          lib: ["es2022", "dom"],
          types: [],
          skipLibCheck: true,
          paths,
        },
        files: ["site.ts"],
      }),
    );
    expect((await run(tsc, ["-p", join(dir, "tsconfig.json")])).stdout).toContain(
      "Unused '@ts-expect-error' directive",
    );
  } finally {
    if (dir) rmSync(dir, { recursive: true });
    server.close();
    await tail.close();
  }
});
