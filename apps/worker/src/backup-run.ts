import { backUp, restoreRawLog } from "./backup.js";
import { env, s3FromEnv } from "./env.js";

// B391: run.sh backup, and run.sh restore <which>. Compose runs them when asked (deploy/compose.yaml).
const [what, name] = process.argv.slice(2);
const place = { s3: s3FromEnv(), bucket: env("S3_BUCKET"), dir: "/backups" };
const say = (line: string) => process.stdout.write(`${line}\n`);
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
try {
  if (what === "restore") say(`${await restoreRawLog({ ...place, name })} files of the raw log are back`);
  else {
    const keep = Number(process.env["OLANVA_BACKUP_KEEP"] || 7);
    if (!Number.isInteger(keep) || keep < 0)
      throw new Error("OLANVA_BACKUP_KEEP is how many backups to keep, or 0 for all");
    const keys = ["OLANVA_SECRET_KEY", "OLANVA_AUTH_SECRET"].map((k) => `\n${k}=${env(k)}`).join("") + "\n";
    const b = await backUp({ ...place, keys, keep, now: new Date() });
    say(`Backed up as ${b.name}: ${mb(b.database)} of database and ${b.rawlog} files of the raw log`);
    if (b.gone.length) say(`Took away ${b.gone.join(", ")}, to keep ${keep}`);
  }
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
}
