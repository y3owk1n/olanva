import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { CreateBucketCommand, GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { asSystem, configVersions, connect, inWorkspace, migrate, sources, workspaces, type Db } from "@olanva/db";

// Tests run against the compose services (compose.yaml).
export const ADMIN_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://olanva:olanva@localhost:5433/olanva";

export const S3_TEST = {
  endpoint: process.env["TEST_S3_ENDPOINT"] ?? "http://localhost:9010",
  region: "us-east-1",
  accessKeyId: "olanva",
  secretAccessKey: "olanva-secret",
};

export type TestDatabase = { url: string; db: Db; drop: () => Promise<void> };

const urlOf = (name: string) => Object.assign(new URL(ADMIN_URL), { pathname: `/${name}` }).toString();
async function asAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: ADMIN_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

// One migrated database for each set of migrations, which the tests copy. Running them all again for
// every file took most of a run's time.
let template: Promise<string> | undefined;
async function migrated(): Promise<string> {
  const dir = fileURLToPath(new URL("../migrations", import.meta.resolve("@olanva/db")));
  const hash = createHash("sha256");
  for (const f of (await readdir(dir)).filter((x) => x.endsWith(".sql")).sort())
    hash.update(f).update(await readFile(join(dir, f)));
  const name = `tpl_${hash.digest("hex").slice(0, 16)}`;
  await asAdmin(async (c) => {
    // One process makes it, and the rest wait. It gets its name last, so a half made one is never copied.
    await c.query("select pg_advisory_lock(7083)");
    if ((await c.query("select 1 from pg_database where datname = $1", [name])).rowCount) return;
    for (const { datname } of (
      await c.query<{ datname: string }>("select datname from pg_database where datname like 'tpl\\_%'")
    ).rows)
      await c.query(`drop database ${datname} with (force)`);
    await c.query("create database tpl_making");
    await migrate(urlOf("tpl_making"));
    await c.query(`alter database tpl_making rename to ${name}`);
  });
  return name;
}

// A new database per test file, so files can run in parallel.
export async function freshDatabase(): Promise<TestDatabase> {
  const name = `t_${randomBytes(6).toString("hex")}`;
  const from = await (template ??= migrated());
  await asAdmin(async (c) => {
    await c.query(`create database ${name} template ${from}`);
    // Nothing here has to outlive a power cut, so no write waits for the disk.
    await c.query(`alter database ${name} set synchronous_commit = off`);
  });
  const url = new URL(urlOf(name));
  const db = connect(url.toString());
  return {
    url: url.toString(),
    db,
    drop: async () => {
      await db.$client.end();
      await asAdmin((c) => c.query(`drop database ${name} with (force)`));
    },
  };
}

// An empty database, as a warehouse a destination loads into. Its URL and a query on it.
export async function freshWarehouseDatabase(): Promise<{
  url: string;
  query: (sql: string) => Promise<Record<string, any>[]>;
  drop: () => Promise<void>;
}> {
  const name = `wh_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  return {
    url: url.toString(),
    query: async (sql) => (await c.query(sql)).rows,
    drop: async () => {
      await c.end();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`drop database ${name} with (force)`);
      await a.end();
    },
  };
}

export const CLICKHOUSE_TEST = {
  url: process.env["TEST_CLICKHOUSE_URL"] ?? "http://localhost:8124",
  user: "olanva",
  password: "olanva",
};

// A new ClickHouse database, and a query on it that returns rows.
export async function freshClickhouse(): Promise<{
  database: string;
  query: (sql: string) => Promise<Record<string, any>[]>;
  drop: () => Promise<void>;
}> {
  const database = `wh_${randomBytes(6).toString("hex")}`;
  const run = async (sql: string, db = "default") => {
    const res = await fetch(`${CLICKHOUSE_TEST.url}/?database=${db}`, {
      method: "POST",
      headers: { "X-ClickHouse-User": CLICKHOUSE_TEST.user, "X-ClickHouse-Key": CLICKHOUSE_TEST.password },
      body: sql,
    });
    if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${await res.text()}`);
    return res.text();
  };
  await run(`CREATE DATABASE ${database}`);
  return {
    database,
    query: async (sql) =>
      (JSON.parse(await run(`${sql} FORMAT JSON`, database)) as { data: Record<string, any>[] }).data,
    drop: async () => void (await run(`DROP DATABASE ${database}`)),
  };
}

// A source in a new workspace, or in workspaceId when given.
export async function seedSource(
  db: Db,
  type: "browser" | "server" = "browser",
  origins: string[] = [],
  workspaceId?: string,
  name = "test",
) {
  const writeKey = `wk_${randomBytes(9).toString("hex")}`;
  const secret = type === "server" ? `sk_${randomBytes(16).toString("hex")}` : undefined;
  const secretHash = secret === undefined ? null : createHash("sha256").update(secret).digest("hex");
  const { ws, src } = await asSystem(db, async (tx) => {
    const [ws] = workspaceId ? [{ id: workspaceId }] : await tx.insert(workspaces).values({ name: "test" }).returning();
    const [src] = await tx
      .insert(sources)
      .values({ workspaceId: ws!.id, name, type, writeKey, secretHash, origins })
      .returning();
    return { ws, src };
  });
  return { workspaceId: ws!.id, sourceId: src!.id, writeKey, secret: secret ?? "" };
}

export function testS3(): S3Client {
  return new S3Client({
    endpoint: S3_TEST.endpoint,
    region: S3_TEST.region,
    forcePathStyle: true,
    credentials: { accessKeyId: S3_TEST.accessKeyId, secretAccessKey: S3_TEST.secretAccessKey },
  });
}

// A new bucket per test file. Left behind on purpose (compose volume).
export async function freshBucket(s3: S3Client): Promise<string> {
  const bucket = `t-${randomBytes(6).toString("hex")}`;
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  return bucket;
}

// Every object in a bucket under a prefix, with its gzipped ndjson lines parsed.
export async function bucketLines<T = unknown>(
  s3: S3Client,
  bucket: string,
  prefix = "",
): Promise<{ key: string; lines: T[] }[]> {
  const keys = ((await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }))).Contents ?? []).map(
    (o) => o.Key!,
  );
  const out: { key: string; lines: T[] }[] = [];
  for (const key of keys) {
    const text = gunzipSync(
      await (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }))).Body!.transformToByteArray(),
    ).toString();
    out.push({
      key,
      lines: text
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as T),
    });
  }
  return out;
}

// A published config version, as publish would store it.
export async function seedConfig(db: Db, workspaceId: string, version: number, body: unknown, publishedAt: Date) {
  await inWorkspace(db, workspaceId, (tx) =>
    tx
      .insert(configVersions)
      .values({ workspaceId, version, body, kind: "publish", author: "test", publishedAt, changes: [] }),
  );
}

export type VendorRequest = {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  raw: string;
  body: any;
};
export type FakeVendor = {
  url: string;
  requests: VendorRequest[];
  // Answer the next requests with these, then 200.
  respond: (...answers: { status: number; headers?: Record<string, string>; body?: unknown }[]) => void;
  close: () => Promise<void>;
};

// A real local HTTP server standing in for a vendor.
export async function fakeVendor(): Promise<FakeVendor> {
  const requests: VendorRequest[] = [];
  let answers: { status: number; headers?: Record<string, string>; body?: unknown }[] = [];
  // Answers CORS like a vendor's public endpoint, so browser parts can reach it.
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "POST",
  };
  const server = createServer((req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString()));
    req.on("end", () => {
      let body: unknown;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        // a form or text body, kept in raw
      }
      requests.push({ path: req.url ?? "/", headers: req.headers, raw, body });
      const a = answers.shift() ?? { status: 200, body: { ok: true } };
      res.writeHead(a.status, { "content-type": "application/json", ...cors, ...a.headers });
      res.end(JSON.stringify(a.body ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
    requests,
    respond: (...a) => (answers = a),
    close: () => new Promise((r) => server.close(() => r())),
  };
}

// A fetch that sends requests for public vendor addresses to the fake vendor, keeping path and
// query, so a module with a fixed vendor address can be tested. Local addresses go as they are.
export function via(vendor: FakeVendor): typeof fetch {
  const origin = new URL(vendor.url).origin;
  return (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input));
    return fetch(
      u.hostname === "127.0.0.1" || u.hostname === "localhost" ? u : `${origin}${u.pathname}${u.search}`,
      init,
    );
  };
}
