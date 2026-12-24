import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIngest } from "@olanva/ingest";
import type { RawLogLine } from "@olanva/spec";
import { freshBucket, freshDatabase, seedSource, testS3, type TestDatabase } from "@olanva/testkit";
import { asSystem, cspReports, events, idHash, warehouseFiles, warehouseState } from "@olanva/db";
import { pruneBlockedHosts, pruneEvents, pruneWarehouseFiles } from "../src/maintenance.js";
import { openLines, pruneRawLog, startRawLogWriter } from "../src/rawlog.js";

const s3 = testS3();
let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

test("B4 accepted events reach the raw log under their source and receive hour", async () => {
  const bucket = await freshBucket(s3);
  const { workspaceId, sourceId, writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const sent = [
    { type: "identify", userId: "u1", messageId: "m1", traits: { email: "a@example.com", plan: "pro" } },
    {
      type: "track",
      event: "Order Completed",
      anonymousId: "a1",
      messageId: "m2",
      properties: { total: 10 },
      channel: "web",
      _metadata: { bundled: [] },
    },
  ];
  const before = new Date().toISOString();
  const res = await createIngest(t.db).request("/v1/batch", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://shop.example" },
    body: JSON.stringify({ writeKey, batch: sent }),
  });
  expect(res.status).toBe(200);

  const writer = startRawLogWriter({ db: t.db, s3, bucket, instance: "test", intervalMs: 100 });
  let keys: string[] = [];
  for (let i = 0; i < 100 && keys.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const list = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
    keys = (list.Contents ?? []).map((o) => o.Key!);
  }
  await writer.stop();

  expect(keys).toHaveLength(1);
  expect(keys[0]).toMatch(
    new RegExp(
      `^raw/ws=${workspaceId}/src=${sourceId}/dt=${before.slice(0, 10)}/hr=${before.slice(11, 13)}/test-\\d+\\.ndjson\\.gz$`,
    ),
  );
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: keys[0] }));
  const text = gunzipSync(await obj.Body!.transformToByteArray()).toString();
  const lines = text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as RawLogLine);
  expect(lines.map((l) => l.id)).toEqual(["m1", "m2"]);

  // Personal fields are kept sealed with the user id's key, and nothing names the person (D12).
  const [identify] = lines;
  expect(identify!.pii).toMatchObject({ enc: "aes-256-gcm" });
  expect(text).not.toContain("a@example.com");
  expect(text).not.toContain('"u1"');
  expect(identify!.event).toEqual({ type: "identify", messageId: "m1", traits: { plan: "pro" } });
  expect(identify!.anchor).toEqual({ type: "user_id", value: idHash("user_id", "u1") });
  // Its visitor id is sealed too, so nothing in the line follows the person.
  expect(lines[1]!.event).toEqual({
    type: "track",
    event: "Order Completed",
    messageId: "m2",
    properties: { total: 10 },
    channel: "web",
    _metadata: { bundled: [] },
  });
  expect(text).not.toContain('"a1"');
  const opened = await asSystem(t.db, (tx) => openLines(tx, workspaceId, lines));
  expect(opened.map((o) => o.event)).toEqual(sent);
});

test("B95 raw log days older than the retention are deleted, judged by the day they were received", async () => {
  const bucket = await freshBucket(s3);
  const put = (key: string) => s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "x" }));
  const now = new Date("2026-12-21T03:00:00Z");
  const keys = [
    "raw/ws=w1/src=s1/dt=2026-09-21/hr=23/a-1.ndjson.gz",
    "raw/ws=w1/src=s1/dt=2026-09-22/hr=00/a-2.ndjson.gz",
    "raw/ws=w1/src=s1/dt=2026-09-22/hr=05/a-3.ndjson.gz",
    "raw/ws=w2/src=s9/dt=2026-01-01/hr=00/a-4.ndjson.gz",
    "raw/ws=w2/src=s9/dt=2026-12-21/hr=02/a-5.ndjson.gz",
    "exports/not-raw.json",
  ];
  for (const k of keys) await put(k);
  // B393: 0 keeps everything.
  expect(await pruneRawLog(s3, bucket, now, 0)).toBe(0);
  // Written today, so an object's modified time says nothing of its day.
  expect(await pruneRawLog(s3, bucket, now, 90)).toBe(2);
  const left = ((await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents ?? []).map((o) => o.Key).sort();
  expect(left).toEqual([keys[5], keys[1], keys[2], keys[4]].sort());
});

test("B95 what a warehouse remembers of files that are gone goes too, and its totals stay", async () => {
  const { workspaceId } = await seedSource(t.db, "server");
  const now = new Date("2026-12-21T03:00:00Z");
  const file = (day: string, loaded: number) => ({
    workspaceId,
    destination: "wh",
    key: `raw/${day}`,
    hour: new Date(`${day}T23:00:00Z`),
    status: "done" as const,
    report: { loaded, erased: 1, blocked: 0, noConsent: 2 },
    nextAt: now,
    updatedAt: now,
  });
  await asSystem(t.db, async (tx) => {
    await tx.insert(warehouseState).values({ workspaceId, destination: "wh", since: now });
    await tx.insert(warehouseFiles).values([file("2026-01-01", 5), file("2026-09-20", 7), file("2026-09-21", 9)]);
  });
  const left = async () =>
    (await asSystem(t.db, (tx) => tx.select().from(warehouseFiles).orderBy(warehouseFiles.key))).map((f) => f.key);
  await pruneWarehouseFiles(t.db, 0, now);
  expect(await left()).toHaveLength(3);
  await pruneWarehouseFiles(t.db, 90, now);
  // The last is a day past what the raw log keeps, and could still be listed.
  expect(await left()).toEqual(["raw/2026-09-21"]);
  await pruneWarehouseFiles(t.db, 90, new Date(now.getTime() + 86_400_000));
  const [state] = await asSystem(t.db, (tx) => tx.select().from(warehouseState));
  expect(state!.earlier).toEqual({ loaded: 21, erased: 3, blocked: 0, noConsent: 6 });
});

test("B393 events older than the days they are kept go, and 0 keeps them all", async () => {
  const { workspaceId, sourceId } = await seedSource(t.db, "server");
  const now = new Date("2026-12-21T03:00:00Z");
  const old = (eventId: string, days: number) => ({
    workspaceId,
    sourceId,
    eventId,
    type: "track",
    name: "E",
    receivedAt: new Date(now.getTime() - days * 86_400_000),
    body: { type: "track", event: "E", messageId: eventId },
  });
  await asSystem(t.db, (tx) => tx.insert(events).values([old("new", 1), old("old", 91), old("older", 900)]));
  const left = async () =>
    (await asSystem(t.db, (tx) => tx.select({ id: events.eventId }).from(events))).map((r) => r.id).sort();
  await pruneEvents(t.db, 0, now);
  expect(await left()).toEqual(["new", "old", "older"]);
  await pruneEvents(t.db, 90, now);
  expect(await left()).toEqual(["new"]);
});

test("B133 a blocked host nobody has met for a week is forgotten", async () => {
  const { workspaceId } = await seedSource(t.db, "browser");
  const now = new Date();
  const seen = (host: string, days: number) => ({
    workspaceId,
    destination: "meta",
    host,
    directive: "img-src",
    lastSeenAt: new Date(now.getTime() - days * 86_400_000),
  });
  await asSystem(t.db, (tx) => tx.insert(cspReports).values([seen("a.example", 1), seen("b.example", 8)]));
  await pruneBlockedHosts(t.db, now);
  expect((await asSystem(t.db, (tx) => tx.select().from(cspReports))).map((r) => r.host)).toEqual(["a.example"]);
});
