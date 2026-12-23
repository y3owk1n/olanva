import { createHash, createVerify, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { asSystem } from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import {
  freshBucket,
  freshClickhouse,
  freshWarehouseDatabase,
  seedSource,
  testS3,
  CLICKHOUSE_TEST,
} from "@olanva/testkit";
import {
  flushRawLog,
  pollErasures as pollErasuresNow,
  routeBatch,
  runPrivacy,
  runWarehouses,
  VersionCache,
} from "@olanva/worker";
import { harness } from "./harness.js";

// Each test loads a warehouse several times over, slower under the whole suite.
vi.setConfig({ testTimeout: 30_000 });

let h: Awaited<ReturnType<typeof harness>>;
const s3 = testS3();
beforeAll(async () => {
  h = await harness();
});
// Dropping a database waits for Postgres to write to disk, up to half a minute while other files
// drop theirs, so it is done here and not on a test's time.
const drops: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const drop of drops) await drop();
  await h.close();
}, 120_000);

const consent = (...purposes: string[]) => ({ consent: { purposes, signals: { answered: true } } });
const all = consent("analytics", "identity");
const lead = { type: "object", properties: { email: { type: "string" } }, required: ["email"] };

// A shop whose warehouse is `dw`, given as a destination with its connection's secrets.
async function shop(dw: { module: string; settings: object; secrets: object }, vendorFetch?: typeof fetch) {
  const w = await h.workspace({ mia: { role: "owner" }, pia: { role: "privacy" } });
  const mia = w.users.mia!;
  expect((await mia.put(`${w.path}/connections/dw`, { module: dw.module, secrets: dw.secrets })).status).toBe(200);
  const draft = await mia.put(`${w.path}/draft`, {
    config: {
      v: 1,
      plan: { "Lead Created": { properties: lead, onViolation: "block" } },
      destinations: { dw: { module: dw.module, settings: dw.settings, connection: "dw", purposes: ["analytics"] } },
    },
  });
  expect(draft.status).toBe(200);
  expect((await mia.post(`${w.path}/publish`)).status).toBe(200);
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const bucket = await freshBucket(s3);
  const versions = new VersionCache(h.t.db);
  const deps = async () => {
    await versions.refresh();
    return {
      db: h.t.db,
      versions,
      catalogue,
      now: () => new Date(),
      secretKey: h.secretKey,
      s3,
      bucket,
      ...(vendorFetch && { fetch: vendorFetch }),
    };
  };
  const ingest = createIngest(h.t.db);
  const collect = async (batch: object[], cookie = "") => {
    const r = await ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example", cookie },
      body: JSON.stringify({ writeKey: web.writeKey, batch }),
    });
    expect(r.status).toBe(200);
    const d = await deps();
    while ((await routeBatch(d)) > 0);
    await flushRawLog({ db: h.t.db, s3, bucket, instance: "test" });
  };
  const load = async () => {
    await runWarehouses(await deps());
    const [state] = (
      await asSystem(h.t.db, (tx) =>
        tx.execute(sql`select last_error from warehouse_state where workspace_id = ${w.ws}`),
      )
    ).rows;
    expect(state?.["last_error"] ?? null).toBeNull();
  };
  const erase = async (type: string, value: string) => {
    expect((await w.users.pia!.post(`${w.path}/privacy/requests`, { kind: "erase", type, value })).status).toBe(202);
    await runPrivacy({ ...(await deps()), secretKey: h.secretKey });
  };
  // A browser whose banner answered, so its anonymous id is kept in ol_id and links.
  const browser = async () => {
    const signals = { answered: true };
    const r = await ingest.request("/v1/consent", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: web.writeKey, purposes: ["analytics"], signals }),
    });
    const cookie = r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const anonymousId = ((await r.json()) as { anonymousId: string }).anonymousId;
    return {
      anonymousId,
      send: (...batch: object[]) =>
        collect(
          batch.map((e) => ({ anonymousId, context: { consent: { purposes: ["analytics"], signals } }, ...e })),
          cookie,
        ),
    };
  };
  const lastErasure = async () => (await w.users.pia!.get(`${w.path}/privacy/requests`)).body.requests[0].report;
  const pollErasures = async () => void (await pollErasuresNow({ ...(await deps()), secretKey: h.secretKey }));
  return { ...w, mia, collect, load, erase, browser, lastErasure, pollErasures, deps };
}

const events = [
  {
    type: "identify",
    messageId: "jo-1",
    anonymousId: "a-jo",
    userId: "u-jo",
    traits: { email: "jo@shop.example", plan: "pro", address: { city: "Leeds" } },
    context: all,
  },
  {
    type: "track",
    event: "Order Completed",
    messageId: "jo-2",
    anonymousId: "a-jo",
    userId: "u-jo",
    properties: { order_id: "o1", total: 30, items: [{ sku: "mug" }] },
    context: all,
  },
  // Signed in. With no ol_id cookie the anonymous id alone is page-scoped and names nobody.
  {
    type: "page",
    messageId: "jo-3",
    anonymousId: "a-jo",
    userId: "u-jo",
    name: "Pricing",
    properties: { path: "/pricing" },
    context: all,
  },
  // The same property, now text (B101).
  {
    type: "track",
    event: "Order Completed",
    messageId: "ann-1",
    anonymousId: "a-ann",
    properties: { order_id: "o2", total: "thirty" },
    context: all,
  },
  // Blocked by the plan, and without the warehouse's purpose (B103).
  { type: "track", event: "Lead Created", messageId: "x-1", anonymousId: "a-x", properties: {}, context: all },
  {
    type: "track",
    event: "Order Completed",
    messageId: "x-2",
    anonymousId: "a-x",
    properties: { total: 5 },
    context: consent("marketing"),
  },
];

test("B100 B101 B102 B103 B104 B105 B106 a Postgres warehouse gets each table, splits a changed type, loads once and forgets an erased person", async () => {
  const pg = await freshWarehouseDatabase();
  try {
    const s = await shop({ module: "postgres", settings: { schema: "analytics" }, secrets: { url: pg.url } });
    await s.collect(events);
    await s.load();
    const q = (text: string) => pg.query(text);

    const tables = (
      await q("select table_name from information_schema.tables where table_schema = 'analytics' order by 1")
    ).map((r) => r["table_name"]);
    expect(tables).toEqual(["identifies", "order_completed", "pages", "profiles", "tracks"]);
    expect(
      await q(
        "select id, event, event_text, total, total_text, order_id, items from analytics.order_completed order by id",
      ),
    ).toEqual([
      {
        id: "ann-1",
        event: "order_completed",
        event_text: "Order Completed",
        total: null,
        total_text: "thirty",
        order_id: "o2",
        items: null,
      },
      {
        id: "jo-2",
        event: "order_completed",
        event_text: "Order Completed",
        total: 30,
        total_text: null,
        order_id: "o1",
        items: '[{"sku":"mug"}]',
      },
    ]);
    expect((await q("select id from analytics.tracks order by id")).map((r) => r["id"])).toEqual(["ann-1", "jo-2"]);
    const [ident] = await q(
      "select user_id, email, plan, address_city, context_consent_purposes from analytics.identifies where id = 'jo-1'",
    );
    expect(ident).toEqual({
      user_id: "u-jo",
      email: "jo@shop.example",
      plan: "pro",
      address_city: "Leeds",
      context_consent_purposes: '["necessary","analytics"]',
    });
    expect(await q("select name, path from analytics.pages")).toEqual([{ name: "Pricing", path: "/pricing" }]);

    // B104: a row per profile, with its identifiers and traits.
    const profiles = await q(
      "select user_id, email, plan, identifiers, merged_into from analytics.profiles order by user_id",
    );
    expect(profiles).toContainEqual({
      user_id: "u-jo",
      email: "jo@shop.example",
      plan: "pro",
      identifiers: expect.stringContaining('"type":"email","value":"jo@shop.example"'),
      merged_into: null,
    });

    // An hour on: a trait changes, and two profiles of one person merge (by email, by user id, then both).
    await asSystem(h.t.db, (tx) =>
      tx.execute(sql`update profiles set updated_at = now() - interval '2 hours' where workspace_id = ${s.ws}`),
    );
    await asSystem(h.t.db, (tx) =>
      tx.execute(sql`update warehouse_state set profiles_at = now() - interval '1 hour' where workspace_id = ${s.ws}`),
    );
    await s.collect([
      { type: "identify", messageId: "jo-4", userId: "u-jo", traits: { plan: "team" }, context: all },
      {
        type: "identify",
        messageId: "kim-1",
        anonymousId: "a-kim",
        traits: { email: "kim@shop.example" },
        context: all,
      },
      { type: "identify", messageId: "kim-2", userId: "u-kim", context: all },
    ]);
    await s.collect([
      { type: "identify", messageId: "kim-3", userId: "u-kim", traits: { email: "kim@shop.example" }, context: all },
    ]);
    await s.load();
    expect((await q("select plan from analytics.profiles where user_id = 'u-jo'"))[0]).toEqual({ plan: "team" });
    const [kim] = await q("select id, merged_into, email from analytics.profiles where user_id = 'u-kim'");
    expect(kim).toMatchObject({ merged_into: null, email: "kim@shop.example" });
    // The absorbed one keeps its row, naming the survivor, with nothing of its own left.
    expect(
      await q(`select user_id, email, identifiers from analytics.profiles where merged_into = '${kim!["id"]}'`),
    ).toEqual([{ user_id: null, email: null, identifiers: "[]" }]);

    // B102, B106: the hour again, as one action, leaves each event once.
    const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    const again = await s.mia.post(`${s.path}/destinations/dw/warehouse/reload`, {
      from: new Date(hour.getTime() - 3_600_000).toISOString(),
      to: new Date(hour.getTime() + 3_600_000).toISOString(),
    });
    expect(again.status).toBe(200);
    expect(again.body.files).toBeGreaterThan(0);
    await s.load();
    expect((await q("select count(*)::int as n from analytics.tracks"))[0]!["n"]).toBe(2);
    expect((await q("select count(*)::int as n from analytics.identifies"))[0]!["n"]).toBe(5);
    expect((await q("select count(*)::int as n from analytics.order_completed"))[0]!["n"]).toBe(2);
    const health = (await s.mia.get(`${s.path}/destinations/dw/warehouse`)).body;
    expect(health).toMatchObject({ newestHour: hour.toISOString(), waiting: 0, failed: 0, lastError: null });
    expect(health.loaded).toMatchObject({ events: 8, erased: 0, blocked: 1, noConsent: 1 });

    // B105: erasing Jo deletes her rows from every table, and a reload never brings them back (B103).
    await s.erase("email", "jo@shop.example");
    expect((await q("select id from analytics.tracks")).map((r) => r["id"])).toEqual(["ann-1"]);
    const left = async (t: string) => (await q(`select id from analytics.${t} order by id`)).map((r) => r["id"]);
    expect(await left("identifies")).toEqual(["kim-1", "kim-2", "kim-3"]);
    expect(await left("pages")).toEqual([]);
    expect(await q("select id from analytics.profiles where user_id = 'u-jo'")).toEqual([]);
    expect(
      (
        await s.mia.post(`${s.path}/destinations/dw/warehouse/reload`, {
          from: new Date(hour.getTime() - 3_600_000).toISOString(),
          to: new Date(hour.getTime() + 3_600_000).toISOString(),
        })
      ).status,
    ).toBe(200);
    await s.load();
    expect((await q("select id from analytics.order_completed order by id")).map((r) => r["id"])).toEqual(["ann-1"]);
    expect(await left("identifies")).toEqual(["kim-1", "kim-2", "kim-3"]);
  } finally {
    drops.push(pg.drop);
  }
});

test("B105 erasing one person of a shared device leaves the other's rows", async () => {
  const pg = await freshWarehouseDatabase();
  try {
    const s = await shop({ module: "postgres", settings: {}, secrets: { url: pg.url } });
    const laptop = await s.browser();
    // Bo's laptop. Jo signs in on it once, and the link to Bo is refused (one user id a person).
    await laptop.send(
      { type: "identify", messageId: "bo-1", userId: "u-bo", traits: { email: "bo@shop.example" } },
      { type: "page", messageId: "bo-2", name: "Home" },
    );
    await laptop.send(
      { type: "identify", messageId: "jo-1", userId: "u-jo", traits: { email: "jo@shop.example" } },
      { type: "track", event: "Order Completed", messageId: "jo-2", userId: "u-jo", properties: { total: 30 } },
    );
    await s.load();
    expect((await pg.query("select id from olanva.identifies order by id")).map((r) => r["id"])).toEqual([
      "bo-1",
      "jo-1",
    ]);

    await s.erase("user_id", "u-jo");
    await s.load();
    expect((await pg.query("select id from olanva.identifies")).map((r) => r["id"])).toEqual(["bo-1"]);
    expect(
      (await pg.query("select id, anonymous_id from olanva.pages")).map((r) => [r["id"], r["anonymous_id"]]),
    ).toEqual([["bo-2", laptop.anonymousId]]);
    expect(await pg.query("select id from olanva.tracks")).toEqual([]);
    expect(
      (await pg.query("select user_id from olanva.profiles where user_id is not null order by 1")).map(
        (r) => r["user_id"],
      ),
    ).toEqual(["u-bo"]);
  } finally {
    drops.push(pg.drop);
  }
});

test("B100 B101 B102 B105 a ClickHouse warehouse gets each table, splits a changed type, holds each event once and forgets an erased person", async () => {
  const ch = await freshClickhouse();
  try {
    const s = await shop({
      module: "clickhouse",
      settings: { url: CLICKHOUSE_TEST.url, database: ch.database, user: CLICKHOUSE_TEST.user },
      secrets: { password: CLICKHOUSE_TEST.password },
    });
    await s.collect(events);
    await s.load();
    expect(
      (await ch.query("SELECT name FROM system.tables WHERE database = currentDatabase() ORDER BY name")).map(
        (r) => r["name"],
      ),
    ).toEqual(["identifies", "order_completed", "pages", "profiles", "tracks"]);
    expect(await ch.query("SELECT id, total, total_text, items FROM order_completed ORDER BY id")).toEqual([
      { id: "ann-1", total: null, total_text: "thirty", items: null },
      { id: "jo-2", total: 30, total_text: null, items: '[{"sku":"mug"}]' },
    ]);
    const [page] = await ch.query("SELECT name, path, toString(received_at) AS at FROM pages");
    expect(page).toMatchObject({
      name: "Pricing",
      path: "/pricing",
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/),
    });

    // B102: without FINAL, so no merge hides a second copy.
    const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    expect(
      (
        await s.mia.post(`${s.path}/destinations/dw/warehouse/reload`, {
          from: new Date(hour.getTime() - 3_600_000).toISOString(),
          to: new Date(hour.getTime() + 3_600_000).toISOString(),
        })
      ).status,
    ).toBe(200);
    await s.load();
    expect(await ch.query("SELECT count() AS n FROM tracks")).toEqual([{ n: 2 }]);

    await s.erase("email", "jo@shop.example");
    expect((await ch.query("SELECT id FROM tracks")).map((r) => r["id"])).toEqual(["ann-1"]);
    expect(await ch.query("SELECT id FROM identifies")).toEqual([]);
  } finally {
    drops.push(ch.drop);
  }
});

// BigQuery and Snowflake, answered here. Each keeps the tables its statements made, checks the
// signed token, and records the statements.
function cloudWarehouses() {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const verify = (jwt: string) => {
    const [head, claims, sig] = jwt.split(".");
    expect(
      createVerify("RSA-SHA256").update(`${head}.${claims}`).verify(keys.publicKey, Buffer.from(sig!, "base64url")),
    ).toBe(true);
    return JSON.parse(Buffer.from(claims!, "base64url").toString()) as Record<string, any>;
  };
  const statements: { vendor: string; sql: string; rows?: any[] }[] = [];
  const tables: Record<string, Record<string, Record<string, string>>> = { bigquery: {}, snowflake: {} };
  const schema = (vendor: string, sql: string) => {
    const t = tables[vendor]!;
    const m = /^(?:CREATE TABLE IF NOT EXISTS|ALTER TABLE) [`"](?:[\w-]+\.)*(\w+)[`"]/.exec(sql);
    if (!m) return;
    const name = m[1]!.toLowerCase();
    t[name] ??= {};
    for (const c of sql.matchAll(/[`"](\w+)[`"] (STRING|FLOAT64|BOOL|TIMESTAMP|VARCHAR|FLOAT|BOOLEAN|TIMESTAMP_TZ)\b/g))
      t[name]![c[1]!.toLowerCase()] = c[2]!;
  };
  const columns = (vendor: string) =>
    Object.entries(tables[vendor]!).flatMap(([t, cols]) =>
      Object.entries(cols).map(([c, ty]) =>
        vendor === "snowflake" ? [t.toUpperCase(), c.toUpperCase(), ty === "VARCHAR" ? "TEXT" : ty] : [t, c, ty],
      ),
    );
  let polls = 0;
  // BigQuery's next queries fail, as an outage would.
  const down = { bigquery: 0 };
  // Runs once, while BigQuery takes its first MERGE.
  const during: { merge?: () => Promise<void> } = {};
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (url === "https://oauth2.example/token") {
      const form = new URLSearchParams(String(init!.body));
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      expect(verify(form.get("assertion")!)).toMatchObject({
        iss: "loader@shop.iam.gserviceaccount.com",
        scope: "https://www.googleapis.com/auth/bigquery",
        aud: "https://oauth2.example/token",
      });
      return Response.json({ access_token: "ya29.test", expires_in: 3600, token_type: "Bearer" });
    }
    if (url === "https://bigquery.googleapis.com/bigquery/v2/projects/shop-data/queries") {
      expect(auth).toBe("Bearer ya29.test");
      if (down.bigquery > 0) {
        down.bigquery--;
        return Response.json(
          { error: { code: 503, message: "The service is currently unavailable." } },
          { status: 503 },
        );
      }
      const b = JSON.parse(String(init!.body));
      expect(b).toMatchObject({ useLegacySql: false, parameterMode: "NAMED", location: "EU" });
      const rows = b.queryParameters.find((p: any) => p.name === "rows")?.parameterValue.value;
      if (b.query.startsWith("MERGE") && during.merge) {
        const run = during.merge;
        delete during.merge;
        await run();
      }
      statements.push({ vendor: "bigquery", sql: b.query, ...(rows && { rows: JSON.parse(rows) }) });
      schema("bigquery", b.query);
      const data = b.query.includes("INFORMATION_SCHEMA") ? columns("bigquery") : [];
      return Response.json({
        jobComplete: true,
        jobReference: { jobId: "j1" },
        rows: data.map((r) => ({ f: r.map((v) => ({ v })) })),
      });
    }
    if (url.startsWith("https://myorg-shop.snowflakecomputing.com/api/v2/statements")) {
      const fp = `SHA256:${createHash("sha256")
        .update(keys.publicKey.export({ type: "spki", format: "der" }))
        .digest("base64")}`;
      expect(verify(auth.slice(7))).toMatchObject({ iss: `MYORG-SHOP.LOADER.${fp}`, sub: "MYORG-SHOP.LOADER" });
      expect(new Headers(init!.headers).get("x-snowflake-authorization-token-type")).toBe("KEYPAIR_JWT");
      // The first statement is still running when first asked about (202).
      if (url.endsWith("/statements/h1")) return Response.json({ resultSetMetaData: {}, data: [] });
      const b = JSON.parse(String(init!.body));
      expect(b).toMatchObject({ database: "SHOP", schema: "OLANVA", warehouse: "LOADING" });
      const binding = b.bindings?.["1"]?.value;
      statements.push({
        vendor: "snowflake",
        sql: b.statement,
        ...(b.statement.startsWith("MERGE") && { rows: JSON.parse(binding) }),
      });
      schema("snowflake", b.statement);
      if (polls++ === 0)
        return Response.json(
          { code: "333334", statementHandle: "h1", statementStatusUrl: "/api/v2/statements/h1" },
          { status: 202 },
        );
      return Response.json({ data: b.statement.includes("INFORMATION_SCHEMA") ? columns("snowflake") : [] });
    }
    throw new Error(`unexpected ${url}`);
  };
  const serviceAccount = JSON.stringify({
    client_email: "loader@shop.iam.gserviceaccount.com",
    private_key: pem,
    token_uri: "https://oauth2.example/token",
  });
  return { fetch, statements, tables, serviceAccount, pem, down, during };
}

test("B100 B101 B105 BigQuery and Snowflake get each table through their APIs, signed with the service account and the key pair", async () => {
  const cloud = cloudWarehouses();
  for (const [module, settings, secrets] of [
    [
      "bigquery",
      { project: "shop-data", dataset: "analytics", location: "EU" },
      { serviceAccount: cloud.serviceAccount },
    ],
    [
      "snowflake",
      { account: "myorg-shop", user: "loader", database: "SHOP", warehouse: "LOADING" },
      { privateKey: cloud.pem },
    ],
  ] as const) {
    const s = await shop({ module, settings, secrets }, cloud.fetch);
    await s.collect(events);
    await s.load();
    expect(Object.keys(cloud.tables[module]!).sort()).toEqual([
      "identifies",
      "order_completed",
      "pages",
      "profiles",
      "tracks",
    ]);
    expect(cloud.tables[module]!["order_completed"]).toMatchObject(
      module === "bigquery" ? { total: "FLOAT64", total_text: "STRING" } : { total: "FLOAT", total_text: "VARCHAR" },
    );
    const merges = cloud.statements.filter((x) => x.vendor === module && x.sql.startsWith("MERGE"));
    const into = (t: string) =>
      merges.find((m) =>
        new RegExp(`^MERGE (INTO )?[\`"]([\\w-]+\\.)*${module === "bigquery" ? t : t.toUpperCase()}[\`"]`).test(m.sql),
      )!;
    // Events are kept once by id. Profiles are replaced.
    expect(into("order_completed").sql).not.toMatch(/WHEN MATCHED/);
    expect(into("order_completed").rows.map((r: any) => [r.id, r.total ?? r.total_text])).toEqual([
      ["jo-2", 30],
      ["ann-1", "thirty"],
    ]);
    expect(into("profiles").sql).toMatch(/WHEN MATCHED THEN UPDATE/);

    if (module === "bigquery") {
      // B105: BigQuery is down for the erasure, and is asked again from the hashes alone.
      cloud.down.bigquery = 1;
      await s.erase("email", "jo@shop.example");
      expect(cloud.statements.filter((x) => x.vendor === module && x.sql.startsWith("DELETE"))).toEqual([]);
      expect((await s.lastErasure()).destinations).toEqual([
        expect.objectContaining({ destination: "dw", status: "failed" }),
      ]);
      await s.pollErasures();
      expect((await s.lastErasure()).destinations).toEqual([
        expect.objectContaining({ destination: "dw", status: "confirmed" }),
      ]);
    } else await s.erase("email", "jo@shop.example");
    const deletes = cloud.statements.filter((x) => x.vendor === module && x.sql.startsWith("DELETE")).map((x) => x.sql);
    expect(deletes.filter((d) => /person_key|PERSON_KEY/.test(d))).toHaveLength(4);
    expect(deletes.filter((d) => /profiles|PROFILES/.test(d))).toHaveLength(1);
  }
});

test("B104 thousands of profiles changed in one instant all reach the table, and only with the warehouse's purposes", async () => {
  const pg = await freshWarehouseDatabase();
  try {
    const s = await shop({ module: "postgres", settings: {}, secrets: { url: pg.url } });
    // As a migration or an import stamps them: 2,400 profiles at one time. A third granted
    // analytics, a third denied it, a third never said.
    await asSystem(h.t.db, async (tx) => {
      await tx.execute(
        sql`insert into profiles (workspace_id, created_at, updated_at) select ${s.ws}, now(), '2026-01-01T00:00:00.123456Z' from generate_series(1, 2400)`,
      );
      await tx.execute(
        sql`insert into profile_consent (workspace_id, profile_id, purpose, granted, source, at) select workspace_id, id, 'analytics', (seq % 3 = 0), 'api', now() from profiles where workspace_id = ${s.ws} and seq % 3 <> 2`,
      );
    });
    const granted = (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ n: number }>(
          sql`select count(*)::int as n from profile_consent where workspace_id = ${s.ws} and granted`,
        ),
      )
    ).rows[0]!.n;
    await s.load();
    expect((await pg.query("select count(*)::int as n from olanva.profiles"))[0]!["n"]).toBe(granted);
  } finally {
    drops.push(pg.drop);
  }
});

test("B105 a person erased while their rows are being written is removed after the write", async () => {
  const cloud = cloudWarehouses();
  const s = await shop(
    {
      module: "bigquery",
      settings: { project: "shop-data", dataset: "analytics", location: "EU" },
      secrets: { serviceAccount: cloud.serviceAccount },
    },
    cloud.fetch,
  );
  await s.collect(events);
  cloud.during.merge = () => s.erase("email", "jo@shop.example");
  await s.load();
  const sql = cloud.statements.map((x) => x.sql);
  const lastMerge = sql.findLastIndex((q) => q.startsWith("MERGE") && !q.includes(".profiles`"));
  expect(sql.slice(lastMerge + 1).filter((q) => q.startsWith("DELETE") && q.includes("person_key"))).toHaveLength(4);
});
