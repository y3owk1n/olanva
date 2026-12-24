import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { connect as dial, createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { encryptSecrets } from "@olanva/config";
import { asSystem, connections, migrate, workspaces } from "@olanva/db";
import { freshDatabase, freshWarehouseDatabase, S3_TEST } from "@olanva/testkit";

const after: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const f of after.splice(0).reverse()) await f();
});

const SETUP = fileURLToPath(new URL("../dist/setup.js", import.meta.url));
async function setup(url: string, key: Buffer, at = "https://olanva.shop.example", more: object = {}) {
  const p = spawn(process.execPath, [SETUP], {
    env: {
      PATH: process.env["PATH"],
      DATABASE_URL: url,
      OLANVA_SECRET_KEY: key.toString("base64"),
      OLANVA_AUTH_SECRET: "a-secret-of-this-install",
      OLANVA_PUBLIC_URL: at,
      S3_ENDPOINT: S3_TEST.endpoint,
      S3_BUCKET: `setup-${randomBytes(4).toString("hex")}`,
      AWS_ACCESS_KEY_ID: S3_TEST.accessKeyId,
      AWS_SECRET_ACCESS_KEY: S3_TEST.secretAccessKey,
      ...more,
    },
  });
  let said = "";
  p.stdout.on("data", (d) => (said += d));
  p.stderr.on("data", (d) => (said += d));
  const code = await new Promise<number | null>((r) => p.once("close", r));
  return { code, said };
}

test("B385 setup stops at a key that can't open what is saved, and goes on with the right one", async () => {
  const t = await freshDatabase();
  after.push(t.drop);
  const key = randomBytes(32);
  await asSystem(t.db, async (tx) => {
    const [w] = await tx.insert(workspaces).values({ name: "Shop" }).returning();
    await tx.insert(connections).values({
      workspaceId: w!.id,
      name: "meta",
      module: "meta",
      secrets: encryptSecrets(key, { token: "t" }),
      hints: {},
      updatedBy: "ann@shop.example",
      updatedAt: new Date(),
    });
  });
  const wrong = await setup(t.url, randomBytes(32));
  expect(wrong.code).toBe(1);
  expect(wrong.said).toContain("Set the one from your backup");
  expect(await setup(t.url, key)).toMatchObject({ code: 0 });
});

test("B386 two setups at once take turns, one waits for a busy table, and an older version refuses", async () => {
  const empty = await freshWarehouseDatabase();
  after.push(empty.drop);
  await Promise.all([migrate(empty.url), migrate(empty.url)]);
  const [first] = await empty.query("select count(*)::int as n from drizzle.__drizzle_migrations");
  expect(first!["n"]).toBeGreaterThan(70);

  // Someone else is using the table.
  await empty.query("begin");
  await empty.query("lock table drizzle.__drizzle_migrations");
  await expect(migrate(empty.url, { tries: 2, waitMs: 50 })).rejects.toThrow();
  const waits = migrate(empty.url, { waitMs: 50 });
  await new Promise((r) => setTimeout(r, 300));
  await empty.query("commit");
  await waits;

  await empty.query(
    "insert into drizzle.__drizzle_migrations (hash, created_at) values ('from a later version', 9999999999999)",
  );
  const old = await setup(empty.url, randomBytes(32));
  expect(old.code).toBe(1);
  expect(old.said).toContain("A newer Olanva has used this database");
});

test("B387 setup takes an address with a slash at the end, and stops at one it can't use before changing anything", async () => {
  const empty = await freshWarehouseDatabase();
  after.push(empty.drop);
  const bare = await setup(empty.url, randomBytes(32), "olanva.shop.example");
  expect(bare.code).toBe(1);
  expect(bare.said).toContain("OLANVA_PUBLIC_URL needs https://");
  const under = await setup(empty.url, randomBytes(32), "https://shop.example/olanva");
  expect(under.code).toBe(1);
  expect(under.said).toContain("so use https://shop.example\n");
  expect(await empty.query("select 1 from pg_namespace where nspname = 'drizzle'")).toHaveLength(0);

  const slash = await setup(empty.url, randomBytes(32), "https://olanva.shop.example/");
  expect(slash.code).toBe(0);
  expect(slash.said).toContain("https://olanva.shop.example/start#");
});

test("B393 setup stops at a number of days it can't read before changing anything, and takes 0", async () => {
  const empty = await freshWarehouseDatabase();
  after.push(empty.drop);
  const keep = (more: object) => setup(empty.url, randomBytes(32), undefined, more);
  for (const [name, value] of [
    ["OLANVA_EVENT_RETENTION_DAYS", "90d"],
    ["OLANVA_RAW_RETENTION_DAYS", "-1"],
    // An audience has to look at some days.
    ["OLANVA_ROLLUP_DAYS", "0"],
  ] as const) {
    const r = await keep({ [name]: value });
    expect(r.code).toBe(1);
    expect(r.said).toContain(`${name} is a number of days`);
  }
  expect(await empty.query("select 1 from pg_namespace where nspname = 'drizzle'")).toHaveLength(0);
  expect(await keep({ OLANVA_EVENT_RETENTION_DAYS: "0", OLANVA_RAW_RETENTION_DAYS: "" })).toMatchObject({ code: 0 });
});

test("B386 setup waits for a database that is still starting", async () => {
  const empty = await freshWarehouseDatabase();
  after.push(empty.drop);
  const real = new URL(empty.url);
  const door = createServer((s) => {
    const to = dial(Number(real.port), real.hostname);
    s.pipe(to).pipe(s);
    for (const end of [s, to]) end.on("error", () => (s.destroy(), to.destroy()));
  });
  await new Promise<void>((r) => door.listen(0, "127.0.0.1", r));
  const { port } = door.address() as AddressInfo;
  await new Promise((r) => door.close(r));
  const url = Object.assign(new URL(empty.url), { host: `127.0.0.1:${port}` }).toString();
  const running = setup(url, randomBytes(32));
  await new Promise((r) => setTimeout(r, 2_500));
  await new Promise<void>((r) => door.listen(port, "127.0.0.1", r));
  after.push(() => new Promise((r) => door.close(r)));
  expect(await running).toMatchObject({ code: 0 });
});
