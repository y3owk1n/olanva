import { hostname } from "node:os";
import { S3Client } from "@aws-sdk/client-s3";
import { connect } from "@fluxwren/db";
import { pruneIngestDedup } from "./maintenance.js";
import { startRawLogWriter } from "./rawlog.js";

function env(name: string): string {
  const v = process.env[name];
  if (!v) {
    process.stderr.write(`${name} is not set\n`);
    process.exit(1);
  }
  return v;
}

// Credentials come from the standard AWS variables.
const s3 = new S3Client({
  ...(process.env["S3_ENDPOINT"] ? { endpoint: process.env["S3_ENDPOINT"], forcePathStyle: true } : {}),
  region: process.env["S3_REGION"] ?? "us-east-1",
});
const db = connect(env("DATABASE_URL"));
const writer = startRawLogWriter({ db, s3, bucket: env("S3_BUCKET"), instance: hostname() });
const prune = setInterval(() => {
  pruneIngestDedup(db).catch((err: unknown) => process.stderr.write(`dedup prune failed: ${String(err)}\n`));
}, 60 * 60 * 1000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(prune);
    void writer.stop().then(() => process.exit(0));
  });
}
process.stdout.write("worker started\n");
