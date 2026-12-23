import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, freshBucket, seedSource, testS3, type FakeVendor } from "@olanva/testkit";
import { deliverDue, flushRawLog, routeBatch, runReplay, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
beforeAll(async () => {
  h = await harness();
  vendor = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

test("B36 replay resends dead deliveries or raw log events with their ids, skips sent unless forced, and reports too old", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await mia.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: {
        hook: { module: "webhook", settings: { url: vendor.url } },
        leads: { module: "webhook", settings: { url: vendor.url }, events: { "Lead Created": {} } },
      },
    },
  });
  await mia.post(`${path}/publish`);

  const s3 = testS3();
  const bucket = await freshBucket(s3);
  let now = new Date();
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const deps = { db: h.t.db, versions, catalogue, now: () => now, secretKey: h.secretKey, s3, bucket };
  const sentIds = () => vendor.requests.flatMap((r) => r.body.batch.map((e: any) => e.messageId));

  const from = new Date(Date.now() - 60_000).toISOString();
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: ["e1", "e2"].map((id) => ({ type: "track", event: "Order Completed", messageId: id, anonymousId: "a1" })),
    }),
  });
  const to = new Date(Date.now() + 60_000).toISOString();
  await flushRawLog({ db: h.t.db, s3, bucket, instance: "test" });
  await routeBatch(deps);

  // The vendor refuses the batch and each event resent alone, so both go dead.
  vendor.respond(...Array.from({ length: 3 }, () => ({ status: 400, body: { error: "bad" } })));
  await deliverDue(deps);
  const run = async (req: object) => {
    const r = await mia.post(`${path}/replays`, req);
    expect(r.status).toBe(202);
    await runReplay(deps);
    await deliverDue(deps);
    return (await mia.get(`${path}/replays/${r.body.replay.id}`)).body.replay;
  };

  const deadRun = await run({ destinations: ["hook"], mode: "dead" });
  expect(deadRun).toMatchObject({ status: "done", report: { resent: 2, alreadySent: 0 } });
  expect(sentIds()).toEqual(["e1", "e2", "e1", "e2", "e1", "e2"]);

  const again = await run({ destinations: ["hook"], mode: "range", from, to });
  expect(again.report).toMatchObject({ resent: 0, alreadySent: 2 });
  expect(sentIds()).toHaveLength(6);

  const forced = await run({ destinations: ["hook"], mode: "range", from, to, force: true });
  expect(forced.report).toMatchObject({ resent: 2, alreadySent: 0 });
  expect(sentIds()).toEqual(["e1", "e2", "e1", "e2", "e1", "e2", "e1", "e2"]);

  now = new Date(Date.now() + 6 * 365 * 86_400_000);
  const old = await run({ destinations: ["hook"], mode: "range", from, to, force: true });
  expect(old.report).toMatchObject({ resent: 0, tooOld: { count: 2, eventIds: ["e1", "e2"] } });
  expect(sentIds()).toHaveLength(8);

  // A destination whose rules do not take these events gets none of them.
  now = new Date();
  const other = await run({ destinations: ["leads"], mode: "range", from, to, force: true });
  expect(other.report).toMatchObject({ resent: 0, notRouted: 2 });
  expect(sentIds()).toHaveLength(8);

  const entries = (await mia.get(`${path}/audit`)).body.entries.filter((e: any) => e.action === "replay");
  expect(entries).toHaveLength(5);
});
