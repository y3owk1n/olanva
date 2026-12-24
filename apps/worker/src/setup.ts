import { firstCode, noAccounts } from "@olanva/auth";
import { decryptSecrets } from "@olanva/config";
import { CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { asSystem, connect, connections, migrate } from "@olanva/db";
import { fillVisits } from "@olanva/insights";
import { env, publicUrlFromEnv, retentionFromEnv, s3FromEnv, secretKeyFromEnv } from "./env.js";

// Run once before the other roles start, and again after each upgrade.
const key = secretKeyFromEnv();
const url = publicUrlFromEnv();
// Only looked at, so a wrong one stops an upgrade while the version before still runs.
retentionFromEnv();
try {
  await migrate(env("DATABASE_URL"));
} catch (err) {
  process.stderr.write(`The database wasn't changed. ${(err as Error).message}\n`);
  process.exit(1);
}
process.stdout.write("database migrated\n");
const db = connect(env("DATABASE_URL"));
// B385: a key that can't open what is saved would leave every tool without its own, one by one and unsaid.
const [saved] = await asSystem(db, (tx) => tx.select({ secrets: connections.secrets }).from(connections).limit(1));
if (saved)
  try {
    decryptSecrets(key, saved.secrets);
  } catch {
    process.stderr.write(
      "OLANVA_SECRET_KEY isn't the one your tools' keys were saved with. Set the one from your backup, then start again.\n",
    );
    process.exit(1);
  }
await fillVisits(db, (line) => process.stdout.write(`${line}\n`));
const nobody = await noAccounts(db.$client);
await db.$client.end();

const s3 = s3FromEnv();
const bucket = env("S3_BUCKET");
try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
} catch {
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  process.stdout.write(`bucket ${bucket} created\n`);
}

// Last, so it is the end of what this says.
const secret = process.env["OLANVA_AUTH_SECRET"];
if (nobody && url && secret)
  process.stdout.write(`\nNobody has an account yet. Make the first one here:\n${url}/start#${firstCode(secret)}\n`);
