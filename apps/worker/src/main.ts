import { hostname } from "node:os";
import { connect } from "@fluxwren/db";
import { env, s3FromEnv } from "./env.js";
import { pruneIngestDedup } from "./maintenance.js";
import { startRawLogWriter } from "./rawlog.js";

const db = connect(env("DATABASE_URL"));
const writer = startRawLogWriter({ db, s3: s3FromEnv(), bucket: env("S3_BUCKET"), instance: hostname() });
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
