import { gzipSync } from "node:zlib";
import { PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { inArray } from "drizzle-orm";
import { asSystem, keysById, rawOutbox, unseal, type Db, type Tx } from "@fluxwren/db";
import { fromRawLogLine, lineAad, type RawLogLine } from "@fluxwren/spec";

const BATCH = 5000;

export type RawLogWriterOptions = {
  db: Db;
  s3: S3Client;
  bucket: string;
  instance: string;
  // Well under B4's 60 seconds.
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
    const rows = await tx.select().from(rawOutbox).orderBy(rawOutbox.id).limit(BATCH).for("update", { skipLocked: true });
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
          ContentType: "application/x-ndjson",
          ContentEncoding: "gzip",
        }),
      );
    }
    await tx.delete(rawOutbox).where(inArray(rawOutbox.id, rows.map((r) => r.id)));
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
      process.stderr.write(`raw log flush failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    });
  }, opts.intervalMs ?? 10_000);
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
export async function openLines(tx: Tx, workspaceId: string, lines: RawLogLine[]): Promise<{ line: RawLogLine; event: Record<string, unknown>; erased: boolean }[]> {
  const keys = await keysById(tx, workspaceId, lines.flatMap((l) => (l.pii.enc === "aes-256-gcm" ? [l.pii.kid] : [])));
  return lines.map((line) => {
    if (line.pii.enc === "none") return { line, event: fromRawLogLine(line), erased: false };
    const key = keys.get(line.pii.kid);
    return { line, event: fromRawLogLine(line, key && unseal(line.pii, key, lineAad(line))), erased: !key };
  });
}
