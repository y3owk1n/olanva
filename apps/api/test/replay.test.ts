import { afterAll, beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { catalogue } from "@olanva/catalogue";
import { asSystem, replays, sources } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { connectorQueue } from "@olanva/intake";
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

test("B36 a replay cut short by a restart goes on from where it was, and sends nothing twice", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await mia.put(`${path}/draft`, {
    config: { v: 1, destinations: { hook: { module: "webhook", settings: { url: vendor.url } } } },
  });
  await mia.post(`${path}/publish`);
  const s3 = testS3();
  const bucket = await freshBucket(s3);
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  let now = new Date();
  const deps = { db: h.t.db, versions, catalogue, now: () => now, secretKey: h.secretKey, s3, bucket };
  const deliver = async () => {
    while ((await deliverDue(deps)) > 0);
  };
  const from = new Date(now.getTime() - 60_000).toISOString();
  const to = new Date(now.getTime() + 60_000).toISOString();
  // A raw log file each.
  const ids = ["cut-1", "cut-2", "cut-3"];
  for (const id of ids) {
    await createIngest(h.t.db).request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({
        writeKey: web.writeKey,
        batch: [{ type: "track", event: "Order Completed", messageId: id, anonymousId: "a1" }],
      }),
    });
    await flushRawLog({ db: h.t.db, s3, bucket, instance: "test" });
  }
  while ((await routeBatch(deps)) > 0);
  await deliver();
  const sent = () =>
    vendor.requests.flatMap((r) => r.body.batch.map((e: any) => e.messageId)).filter((id: string) => ids.includes(id));
  expect(sent().sort()).toEqual(ids);

  // The storage never answers for the second file, as when the worker is stopped there.
  let reads = 0;
  const stuck = new Proxy(s3, {
    get: (on, k) =>
      k === "send"
        ? (command: any) =>
            command.constructor.name === "GetObjectCommand" && ++reads === 2 ? new Promise(() => {}) : on.send(command)
        : Reflect.get(on, k),
  });
  const asked = await mia.post(`${path}/replays`, { destinations: ["hook"], mode: "range", from, to, force: true });
  const look = async () => (await mia.get(`${path}/replays/${asked.body.replay.id}`)).body.replay;
  void runReplay({ ...deps, s3: stuck });
  await expect.poll(async () => (await look()).report?.resent).toBe(1);
  await deliver();
  expect(sent()).toHaveLength(4);

  // Left alone while it may still be at work, then taken up.
  expect(await runReplay(deps)).toBe(0);
  now = new Date(now.getTime() + 6 * 60_000);
  expect(await runReplay(deps)).toBe(1);
  await deliver();
  expect(await look()).toMatchObject({ status: "done", report: { resent: 3 } });
  expect(sent().sort()).toEqual([...ids, ...ids].sort());

  // From before how far one got was kept, so it says so instead of sending unasked.
  await asSystem(h.t.db, (tx) =>
    tx
      .update(replays)
      .set({ status: "running", workedAt: null, reached: null })
      .where(eq(replays.id, asked.body.replay.id)),
  );
  expect(await runReplay(deps)).toBe(0);
  expect(await look()).toMatchObject({
    status: "failed",
    report: { error: expect.stringContaining("Send them again") },
  });
});

test("B36 B45 a replay knows someone by the phone number their source's country completes, and what they agreed to", async () => {
  const { path, users } = await h.workspace({ mia: { role: "owner" } });
  const mia = users.mia!;
  await mia.put(`${path}/connections/forms`, { module: "signed-webhook", secrets: { signingSecret: "whsec-forms" } });
  const made = await mia.post(`${path}/sources`, {
    name: "forms",
    type: "connector",
    module: "signed-webhook",
    connection: "forms",
    settings: { header: "x", event: "Lead Created", id: "id" },
  });
  expect(made.status).toBe(201);
  expect((await mia.patch(`${path}/sources/${made.body.source.id}`, { country: "MY" })).status).toBe(200);
  await mia.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: { hook: { module: "webhook", settings: { url: vendor.url }, purposes: ["analytics"] } },
    },
  });
  await mia.post(`${path}/publish`);
  const [source] = await asSystem(h.t.db, (tx) => tx.select().from(sources).where(eq(sources.id, made.body.source.id)));
  const s3 = testS3();
  const bucket = await freshBucket(s3);
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const deps = { db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey, s3, bucket };
  const at = new Date().toISOString();
  const phone = "012-345 6789";
  await connectorQueue(h.t.db)(
    source!,
    [
      {
        type: "identify",
        dedupKey: "i1",
        timestamp: at,
        traits: { phone },
        consent: [{ purpose: "analytics", granted: true, at }],
      },
      { type: "track", event: "Lead Created", dedupKey: "l1", timestamp: at, context: { traits: { phone } } },
    ],
    async () => undefined,
  );
  await flushRawLog({ db: h.t.db, s3, bucket, instance: "test" });
  while ((await routeBatch(deps)) > 0);
  while ((await deliverDue(deps)) > 0);
  const { body } = await mia.post(`${path}/replays`, {
    destinations: ["hook"],
    mode: "range",
    from: new Date(Date.parse(at) - 60_000).toISOString(),
    to: new Date(Date.parse(at) + 60_000).toISOString(),
    force: true,
  });
  await runReplay(deps);
  expect((await mia.get(`${path}/replays/${body.replay.id}`)).body.replay.report).toMatchObject({
    resent: 2,
    noConsent: 0,
  });
});
