import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { createIngest } from "@olanva/ingest";
import { asSystem } from "@olanva/db";
import type { RawLogLine } from "@olanva/spec";
import { freshBucket, freshDatabase, seedSource, testS3, type TestDatabase } from "@olanva/testkit";
import { flushRawLog, openLines } from "@olanva/worker";

export type Site = {
  origin: string;
  writeKey: string;
  workspaceId: string;
  sourceId: string;
  t: TestDatabase;
  // Pages and scripts served on the same origin as the collector (/_e/, D4).
  files: Map<string, { type: string; body: string; headers?: Record<string, string> }>;
  // The site's own backend: POST handlers by path, which get the browser's cookies.
  backend: Map<string, (req: Request) => Promise<Response>>;
  // The site and its collector, to serve under another name.
  fetch: (req: Request) => Response | Promise<Response>;
  rawLog: () => Promise<Record<string, unknown>[]>;
  close: () => Promise<void>;
};

// now: the collector's clock, for tests that move time.
export async function startSite(opts: { now?: () => Date } = {}): Promise<Site> {
  const t = await freshDatabase();
  const s3 = testS3();
  const bucket = await freshBucket(s3);
  const files = new Map<string, { type: string; body: string; headers?: Record<string, string> }>();
  const backend = new Map<string, (req: Request) => Promise<Response>>();
  const app = new Hono();
  app.route("/_e", createIngest(t.db, { secretKey: randomBytes(32), ...(opts.now && { now: opts.now }) }));
  app.post("*", (c) => backend.get(c.req.path)?.(c.req.raw) ?? c.notFound());
  app.get("*", (c) => {
    const f = files.get(c.req.path);
    return f ? c.body(f.body, 200, { "content-type": f.type, ...f.headers }) : c.notFound();
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => server.once("listening", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { writeKey, workspaceId, sourceId } = await seedSource(t.db, "browser", [origin]);

  return {
    origin,
    writeKey,
    workspaceId,
    sourceId,
    t,
    files,
    backend,
    fetch: (req) => app.fetch(req),
    rawLog: async () => {
      await flushRawLog({ db: t.db, s3, bucket, instance: "e2e" });
      const list = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
      const events: Record<string, unknown>[] = [];
      for (const o of list.Contents ?? []) {
        const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: o.Key }));
        const text = gunzipSync(await obj.Body!.transformToByteArray()).toString();
        const lines = text
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as RawLogLine);
        // Personal fields unsealed with their keys, as replay reads them.
        for (const { event } of await asSystem(t.db, (tx) => openLines(tx, workspaceId, lines))) events.push(event);
      }
      return events;
    },
    close: async () => {
      const closed = new Promise((r) => server.close(r));
      // A page can still be holding one open.
      if ("closeAllConnections" in server) server.closeAllConnections();
      await closed;
      await t.drop();
    },
  };
}
