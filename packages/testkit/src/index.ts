import { createHash, randomBytes } from "node:crypto";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { asSystem, connect, migrate, sources, workspaces, type Db } from "@fluxwren/db";

// Tests run against the compose services (compose.yaml).
export const ADMIN_URL = process.env["TEST_DATABASE_URL"] ?? "postgres://fluxwren:fluxwren@localhost:5433/fluxwren";

export const S3_TEST = {
  endpoint: process.env["TEST_S3_ENDPOINT"] ?? "http://localhost:9010",
  region: "us-east-1",
  accessKeyId: "fluxwren",
  secretAccessKey: "fluxwren-secret",
};

export type TestDatabase = { url: string; db: Db; drop: () => Promise<void> };

// A new database per test file, migrated, so files can run in parallel.
export async function freshDatabase(): Promise<TestDatabase> {
  const name = `t_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  await migrate(url.toString());
  const db = connect(url.toString());
  return {
    url: url.toString(),
    db,
    drop: async () => {
      await db.$client.end();
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      await c.query(`drop database ${name} with (force)`);
      await c.end();
    },
  };
}

// A source in a new workspace, or in workspaceId when given.
export async function seedSource(db: Db, type: "browser" | "server" = "browser", origins: string[] = [], workspaceId?: string) {
  const writeKey = `wk_${randomBytes(9).toString("hex")}`;
  const secret = type === "server" ? `sk_${randomBytes(16).toString("hex")}` : undefined;
  const secretHash = secret === undefined ? null : createHash("sha256").update(secret).digest("hex");
  const { ws, src } = await asSystem(db, async (tx) => {
    const [ws] = workspaceId ? [{ id: workspaceId }] : await tx.insert(workspaces).values({ name: "test" }).returning();
    const [src] = await tx.insert(sources).values({ workspaceId: ws!.id, name: "test", type, writeKey, secretHash, origins }).returning();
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
