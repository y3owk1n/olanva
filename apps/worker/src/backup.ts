import { chown, link, mkdir, open, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { RAW_FILE } from "./rawlog.js";

// B391: a backup is a folder named by when it was made, in UTC, with three things in it:
//   olanva.dump   the database, put in the folder above by pg_dump just before (deploy/compose.yaml)
//   rawlog/       the raw log, a file for each of its own
//   olanva.keys   what opens the keys saved for the tools
const NAME = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d$/;
export const DUMP = ".olanva.dump";
const AT_ONCE = 16;

type Place = { s3: S3Client; bucket: string; dir: string };

async function each<T>(list: T[], work: (one: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let i = next++; i < list.length; i = next++) await work(list[i]!);
    }),
  );
}

const made = async (dir: string) => (await readdir(dir)).filter((n) => NAME.test(n)).sort();

// Every file under a folder, by its path in it.
async function files(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name).slice(dir.length + 1));
}

// keep: how many backups stay, the newest. 0 keeps all.
export async function backUp({ s3, bucket, dir, keys, keep, now }: Place & { keys: string; keep: number; now: Date }) {
  const name = now.toISOString().slice(0, 19).replace("T", "_").replaceAll(":", "-");
  // Under another name until all of it is there, so half a backup is never taken for one.
  const part = join(dir, `.${name}`);
  for (const left of await readdir(dir))
    if (left[0] === "." && NAME.test(left.slice(1))) await rm(join(dir, left), { recursive: true });
  await mkdir(part, { mode: 0o700 });

  await rename(join(dir, DUMP), join(part, "olanva.dump")).catch(() => {
    throw new Error("The database wasn't copied. docker compose logs dump says why");
  });
  const dump = await open(join(part, "olanva.dump"));
  const start = (await dump.read(Buffer.alloc(5), 0, 5, 0)).buffer.toString();
  const { size } = await dump.stat();
  await dump.close();
  if (start !== "PGDMP") throw new Error("The copy of the database is broken");

  // After the database. What is written to the raw log in between is then in both, never in neither.
  const log = join(part, "rawlog");
  await mkdir(log);
  const before = (await made(dir)).at(-1);
  let count = 0;
  let token: string | undefined;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, ...(token && { ContinuationToken: token }) }));
    await each(r.Contents ?? [], async (o) => {
      const to = resolve(log, o.Key!);
      if (!to.startsWith(log + sep)) throw new Error(`${o.Key} can't be a file's name`);
      await mkdir(dirname(to), { recursive: true });
      const at = o.LastModified!;
      // One that hasn't changed since the last backup is the same file in both, so it takes no more room.
      const old = before && join(dir, before, "rawlog", o.Key!);
      const had = old ? await stat(old).catch(() => undefined) : undefined;
      if (had?.size === o.Size && had?.mtimeMs === at.getTime())
        if (
          await link(old!, to).then(
            () => true,
            () => false,
          )
        )
          return void count++;
      try {
        const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: o.Key! }));
        await pipeline(got.Body as Readable, createWriteStream(to, { mode: 0o600 }));
      } catch (err) {
        // Older than the raw log is kept, and gone since it was listed (B95).
        if ((err as Error).name === "NoSuchKey") return;
        throw err;
      }
      await utimes(to, at, at);
      count++;
    });
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);

  await writeFile(join(part, "olanva.keys"), keys, { mode: 0o600 });
  // It is made as root. Whoever owns the folder it goes in can copy it away.
  const { uid, gid } = await stat(dir);
  for (const f of ["", ...(await readdir(part, { recursive: true }))]) await chown(join(part, f), uid, gid);
  await rename(part, join(dir, name));

  const all = await made(dir);
  const gone = keep ? all.slice(0, -keep) : [];
  for (const old of gone) await rm(join(dir, old), { recursive: true });
  return { name, database: size, rawlog: count, gone };
}

// The raw log of a backup, back where it was. The database goes back with pg_restore.
export async function restoreRawLog({ s3, bucket, dir, name }: Place & { name: string | undefined }): Promise<number> {
  const all = await made(dir);
  if (!name || !all.includes(name))
    throw new Error(`Say which backup. ${all.length ? `There are:\n${all.join("\n")}` : "There are none"}`);
  const log = join(dir, name, "rawlog");
  const list = await files(log);
  await each(list, async (key) => {
    const from = join(log, key);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key.split(sep).join("/"),
        Body: createReadStream(from),
        ContentLength: (await stat(from)).size,
        ...RAW_FILE,
      }),
    );
  });
  return list.length;
}
