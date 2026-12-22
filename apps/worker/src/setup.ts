import { CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { connect, migrate } from "@olanva/db";
import { fillVisits } from "@olanva/insights";
import { env, s3FromEnv, secretKeyFromEnv } from "./env.js";

// Run once before the other roles start, and again after each upgrade.
secretKeyFromEnv();
await migrate(env("DATABASE_URL"));
process.stdout.write("database migrated\n");
const db = connect(env("DATABASE_URL"));
await fillVisits(db, (line) => process.stdout.write(`${line}\n`));
await db.$client.end();

const s3 = s3FromEnv();
const bucket = env("S3_BUCKET");
try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
} catch {
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  process.stdout.write(`bucket ${bucket} created\n`);
}
