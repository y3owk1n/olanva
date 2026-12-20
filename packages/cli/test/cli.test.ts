import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { asSystem, sources } from "@fluxwren/db";
import { freshDatabase, type TestDatabase } from "@fluxwren/testkit";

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

  const browser = await cli("source", "create", "--workspace", ws["id"]!, "--name", "web", "--type", "browser", "--origin", "https://shop.example");
  expect(browser["writeKey"]).toMatch(/^wk_/);
  expect(browser["secret"]).toBeUndefined();

  const server = await cli("source", "create", "--workspace", ws["id"]!, "--name", "api", "--type", "server");
  expect(server["secret"]).toMatch(/^sk_/);
  const [row] = await asSystem(t.db, (tx) => tx.select().from(sources).where(eq(sources.id, server["id"]!)));
  expect(row!.secretHash).toBe(createHash("sha256").update(server["secret"]!).digest("hex"));
  expect(JSON.stringify(row)).not.toContain(server["secret"]!);
});
