import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIngest } from "@fluxwren/ingest";
import type { RawLogLine } from "@fluxwren/spec";
import { freshBucket, freshDatabase, seedSource, testS3, type TestDatabase } from "@fluxwren/testkit";
import { asSystem, idHash } from "@fluxwren/db";
import { openLines, startRawLogWriter } from "../src/rawlog.js";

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
    { type: "track", event: "Order Completed", anonymousId: "a1", messageId: "m2", properties: { total: 10 }, channel: "web", _metadata: { bundled: [] } },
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
    new RegExp(`^raw/ws=${workspaceId}/src=${sourceId}/dt=${before.slice(0, 10)}/hr=${before.slice(11, 13)}/test-\\d+\\.ndjson\\.gz$`),
  );
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: keys[0] }));
  const text = gunzipSync(await obj.Body!.transformToByteArray()).toString();
  const lines = text.trim().split("\n").map((l) => JSON.parse(l) as RawLogLine);
  expect(lines.map((l) => l.id)).toEqual(["m1", "m2"]);

  // Personal fields are kept sealed with the user id's key, and nothing names the person (D12).
  const [identify] = lines;
  expect(identify!.pii).toMatchObject({ enc: "aes-256-gcm" });
  expect(text).not.toContain("a@example.com");
  expect(text).not.toContain('"u1"');
  expect(identify!.event).toEqual({ type: "identify", messageId: "m1", traits: { plan: "pro" } });
  expect(identify!.anchor).toEqual({ type: "user_id", value: idHash("user_id", "u1") });
  expect(lines[1]!.event).toEqual(sent[1]);
  const opened = await asSystem(t.db, (tx) => openLines(tx, workspaceId, lines));
  expect(opened.map((o) => o.event)).toEqual(sent);
});
