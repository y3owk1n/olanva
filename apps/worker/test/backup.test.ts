import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, expect, test } from "vitest";
import { bucketLines, freshBucket, testS3 } from "@olanva/testkit";
import { gzipSync } from "node:zlib";
import { backUp, restoreRawLog } from "../src/backup.js";

const s3 = testS3();
let dir: string;
let bucket: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "olanva-backup-"));
  bucket = await freshBucket(s3);
});
afterEach(() => rm(dir, { recursive: true }));

const file = (key: string, n: number) =>
  s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: gzipSync(`${JSON.stringify({ n })}\n`) }));
const run = async (day: number, keep = 7) => {
  await writeFile(join(dir, ".olanva.dump"), `PGDMP of day ${day}`);
  return backUp({ s3, bucket, dir, keep, keys: "OLANVA_SECRET_KEY=k\n", now: new Date(Date.UTC(2026, 11, day, 3)) });
};

test("B391 a backup has the database, the keys and every event, and goes back as it was", async () => {
  const [a, b] = [
    "raw/ws=1/src=2/dt=2026-12-01/hr=03/host-1.ndjson.gz",
    "raw/ws=1/src=2/dt=2026-12-02/hr=03/host-9.ndjson.gz",
  ];
  await file(a, 1);
  await file(b, 2);
  expect(await run(1)).toMatchObject({ name: "2026-12-01_03-00-00", rawlog: 2, gone: [] });
  const at = join(dir, "2026-12-01_03-00-00");
  expect(await readFile(join(at, "olanva.dump"), "utf8")).toBe("PGDMP of day 1");
  expect(await readFile(join(at, "olanva.keys"), "utf8")).toBe("OLANVA_SECRET_KEY=k\n");
  expect((await stat(at)).mode & 0o077).toBe(0);

  const kept = await bucketLines(s3, bucket);
  for (const Key of [a, b]) await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
  await expect(restoreRawLog({ s3, bucket, dir, name: "yesterday" })).rejects.toThrow("2026-12-01_03-00-00");
  expect(await restoreRawLog({ s3, bucket, dir, name: "2026-12-01_03-00-00" })).toBe(2);
  expect(await bucketLines(s3, bucket)).toEqual(kept);
});

test("B391 each backup is whole, takes room only for what is new, and the oldest go", async () => {
  await file("raw/old", 1);
  await run(1, 2);
  await file("raw/new", 2);
  await run(2, 2);
  const of = (day: number, key: string) => stat(join(dir, `2026-12-0${day}_03-00-00`, "rawlog/raw", key));
  expect((await of(2, "old")).ino).toBe((await of(1, "old")).ino);
  // One that changed is copied again.
  await file("raw/old", 34567);
  expect((await run(3, 2)).gone).toEqual(["2026-12-01_03-00-00"]);
  expect((await readdir(dir)).sort()).toEqual(["2026-12-02_03-00-00", "2026-12-03_03-00-00"]);
  expect((await of(3, "old")).ino).not.toBe((await of(2, "old")).ino);
  expect((await of(3, "new")).size).toBe((await of(2, "new")).size);
});

test("B391 one that can't be finished is never taken for a backup, and takes none away", async () => {
  await run(1, 1);
  const again = { s3, bucket, dir, keep: 1, keys: "", now: new Date(Date.UTC(2026, 11, 2)) };
  await expect(backUp(again)).rejects.toThrow("The database wasn't copied");
  await writeFile(join(dir, ".olanva.dump"), "pg_dump: error");
  await expect(backUp({ ...again, now: new Date(Date.UTC(2026, 11, 3)) })).rejects.toThrow("broken");
  expect((await readdir(dir)).filter((n) => n[0] !== ".")).toEqual(["2026-12-01_03-00-00"]);
  await run(4, 1);
  expect(await readdir(dir)).toEqual(["2026-12-04_03-00-00"]);
});
