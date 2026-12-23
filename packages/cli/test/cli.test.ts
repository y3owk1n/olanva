import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApi, Tail } from "@olanva/api";
import { createAuth } from "@olanva/auth";
import { asSystem, sources } from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { freshDatabase, type TestDatabase } from "@olanva/testkit";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../dist/main.js", import.meta.url));
let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

async function cli(...args: string[]) {
  const { stdout } = await run("node", [bin, ...args, "--json"], { env: { ...process.env, DATABASE_URL: t.url } });
  return JSON.parse(stdout) as Record<string, string>;
}

test("B14 workspace and source create print ids, keys and a one-time secret stored as a hash", async () => {
  const ws = await cli("workspace", "create", "Shop");
  expect(ws["id"]).toMatch(/^[0-9a-f-]{36}$/);

  const browser = await cli(
    "source",
    "create",
    "--workspace",
    ws["id"]!,
    "--name",
    "web",
    "--type",
    "browser",
    "--origin",
    "https://shop.example",
  );
  expect(browser["writeKey"]).toMatch(/^wk_/);
  expect(browser["secret"]).toBeUndefined();

  const server = await cli("source", "create", "--workspace", ws["id"]!, "--name", "api", "--type", "server");
  expect(server["secret"]).toMatch(/^sk_/);
  const [row] = await asSystem(t.db, (tx) => tx.select().from(sources).where(eq(sources.id, server["id"]!)));
  expect(row!.secretHash).toBe(createHash("sha256").update(server["secret"]!).digest("hex"));
  expect(JSON.stringify(row)).not.toContain(server["secret"]!);
});

test("admin create makes an instance admin who signs in and owns a workspace made with --owner", async () => {
  const env = { OLANVA_AUTH_SECRET: "a".repeat(32), OLANVA_PUBLIC_URL: "http://console.test" };
  const { stdout } = await run("node", [bin, "admin", "create", "--email", "ops@shop.example", "--json"], {
    env: { ...process.env, DATABASE_URL: t.url, ...env },
  });
  const admin = JSON.parse(stdout) as Record<string, string>;
  const { stdout: ws } = await run(
    "node",
    [bin, "workspace", "create", "Shop", "--owner", "ops@shop.example", "--json"],
    { env: { ...process.env, DATABASE_URL: t.url } },
  );
  const workspaceId = (JSON.parse(ws) as Record<string, string>)["id"]!;

  const auth = createAuth({ pool: t.db.$client, secret: env.OLANVA_AUTH_SECRET, baseURL: env.OLANVA_PUBLIC_URL });
  const app = createApi({
    db: t.db,
    auth,
    catalogue,
    secretKey: Buffer.alloc(32),
    publicUrl: env.OLANVA_PUBLIC_URL,
    now: () => new Date(),
    tail: new Tail(t.db),
  });
  const signIn = await app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { origin: env.OLANVA_PUBLIC_URL, "content-type": "application/json" },
    body: JSON.stringify({ email: "ops@shop.example", password: admin["password"] }),
  });
  expect(signIn.status).toBe(200);
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const list = await (await app.request("/api/v1/workspaces", { headers: { cookie } })).json();
  expect(list.workspaces).toEqual([expect.objectContaining({ id: workspaceId, role: "owner" })]);
  const created = await app.request("/api/v1/workspaces", {
    method: "POST",
    headers: { cookie, origin: env.OLANVA_PUBLIC_URL, "content-type": "application/json" },
    body: JSON.stringify({ name: "Second" }),
  });
  expect(created.status).toBe(201);
});
