import { CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { connect, migrate } from "@fluxwren/db";
import { env, s3FromEnv } from "./env.js";

// Run once before the other roles start, and again after each upgrade.
const db = connect(env("DATABASE_URL"));
await migrate(db);
await db.$client.end();
process.stdout.write("database migrated\n");

const s3 = s3FromEnv();
const bucket = env("S3_BUCKET");
try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
} catch {
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  process.stdout.write(`bucket ${bucket} created\n`);
}
