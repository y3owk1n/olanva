import { gzipSync } from "node:zlib";
import { DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { inArray } from "drizzle-orm";
import { asSystem, keysById, rawOutbox, unseal, type Db, type Tx } from "@olanva/db";
import { fromRawLogLine, lineAad, type RawLogLine } from "@olanva/spec";

const BATCH = 5000;
// How each file of it is kept.
export const RAW_FILE = { ContentType: "application/x-ndjson", ContentEncoding: "gzip" };

export type RawLogWriterOptions = {
  db: Db;
  s3: S3Client;
  bucket: string;
  instance: string;
  // Within B4's 60 seconds. Not much sooner, as each source gets a file each time, and a disk can only hold so many.
  intervalMs?: number;
};

// raw/ws=<workspace>/src=<source>/dt=<yyyy-mm-dd>/hr=<hh>/<instance>-<seq>.ndjson.gz
function partition(ws: string, src: string, receivedAt: Date): string {
  const iso = receivedAt.toISOString();
  return `raw/ws=${ws}/src=${src}/dt=${iso.slice(0, 10)}/hr=${iso.slice(11, 13)}`;
}

// Moves one batch of outbox rows into the bucket. Rows are deleted only after
// every object is written, so a crash leaves them for the next run.
export async function flushRawLog({ db, s3, bucket, instance }: RawLogWriterOptions): Promise<number> {
  return asSystem(db, async (tx) => {
    const rows = await tx
      .select()
      .from(rawOutbox)
      .orderBy(rawOutbox.id)
      .limit(BATCH)
      .for("update", { skipLocked: true });
    if (rows.length === 0) return 0;

    const files = new Map<string, typeof rows>();
    for (const row of rows) {
      const key = partition(row.workspaceId, row.sourceId, row.receivedAt);
      files.set(key, [...(files.get(key) ?? []), row]);
    }
    for (const [prefix, lines] of files) {
      const body = gzipSync(lines.map((r) => JSON.stringify(r.line)).join("\n") + "\n");
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `${prefix}/${instance}-${lines[0]!.id}.ndjson.gz`,
          Body: body,
          ...RAW_FILE,
        }),
      );
    }
    await tx.delete(rawOutbox).where(
      inArray(
        rawOutbox.id,
        rows.map((r) => r.id),
      ),
    );
    return rows.length;
  });
}

export function startRawLogWriter(opts: RawLogWriterOptions): { stop: () => Promise<void> } {
  let running: Promise<unknown> = Promise.resolve();
  let stopped = false;
  const tick = async () => {
    // Drain in batches, then wait for the next tick.
    while (!stopped && (await flushRawLog(opts)) === BATCH);
  };
  const timer = setInterval(() => {
    running = running.then(tick).catch((err: unknown) => {
      process.stderr.write(
        `raw log flush failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
      );
    });
  }, opts.intervalMs ?? 30_000);
  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}

// Lines back as events (B93). A line whose key erasure deleted comes back without its personal
// fields, marked erased.
export async function openLines(
  tx: Tx,
  workspaceId: string,
  lines: RawLogLine[],
): Promise<{ line: RawLogLine; event: Record<string, unknown>; erased: boolean }[]> {
  const keys = await keysById(
    tx,
    workspaceId,
    lines.flatMap((l) => (l.pii.enc === "aes-256-gcm" ? [l.pii.kid] : [])),
  );
  return lines.map((line) => {
    if (line.pii.enc === "none") return { line, event: fromRawLogLine(line), erased: false };
    const key = keys.get(line.pii.kid);
    return { line, event: fromRawLogLine(line, key && unseal(line.pii, key, lineAad(line))), erased: !key };
  });
}

// The prefixes one level under a prefix, such as each ws= under raw/.
export async function children(s3: S3Client, bucket: string, prefix: string): Promise<string[]> {
  const out: string[] = [];
  let token: string | undefined;
  do {
    const r = await s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        Delimiter: "/",
        ...(token ? { ContinuationToken: token } : {}),
      }),
    );
    out.push(...(r.CommonPrefixes ?? []).map((p) => p.Prefix!));
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return out;
}

// B95: day partitions older than the retention go, judged by their dt= (the day received),
// never by when the object was written. 0 keeps them for good (B393). Returns how many objects went.
export async function pruneRawLog(s3: S3Client, bucket: string, now: Date, days: number): Promise<number> {
  if (!days) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  let gone = 0;
  for (const ws of await children(s3, bucket, "raw/"))
    for (const src of await children(s3, bucket, ws))
      for (const dt of await children(s3, bucket, src)) {
        const day = /dt=(\d{4}-\d{2}-\d{2})\/$/.exec(dt)?.[1];
        if (!day || day >= cutoff) continue;
        let token: string | undefined;
        do {
          const r = await s3.send(
            new ListObjectsV2Command({ Bucket: bucket, Prefix: dt, ...(token ? { ContinuationToken: token } : {}) }),
          );
          const keys = (r.Contents ?? []).map((o) => ({ Key: o.Key! }));
          if (keys.length)
            await s3.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }));
          gone += keys.length;
          token = r.IsTruncated ? r.NextContinuationToken : undefined;
        } while (token);
      }
  return gone;
}
