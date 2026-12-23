import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, freshBucket, seedSource, testS3, type FakeVendor } from "@olanva/testkit";
import { deliverDue, flushRawLog, routeBatch, runReplay, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
let clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
  vendor = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

const revenue = { type: "object", properties: { revenue: { type: "number" } }, required: ["revenue"] };

// A workspace with a webhook and the given plan published, and a server source to post through.
async function shop(plan: object) {
  const w = await h.workspace({ mia: { role: "marketer" } });
  const api = await seedSource(h.t.db, "server", [], w.ws, "api");
  const publish = async (p: object) => {
    const r = await w.users.mia!.put(`${w.path}/draft`, {
      config: { v: 1, plan: p, destinations: { hook: { module: "webhook", settings: { url: vendor.url } } } },
    });
    expect(r.status).toBe(200);
    expect((await w.users.mia!.post(`${w.path}/publish`)).status).toBe(200);
  };
  await publish(plan);
  const ingest = createIngest(h.t.db, { now: () => clock });
  const send = async (batch: object[]) => {
    const r = await ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
      body: JSON.stringify({ batch }),
    });
    expect(r.status).toBe(200);
  };
  const versions = new VersionCache(h.t.db);
  const deps = { db: h.t.db, versions, catalogue, now: () => clock, secretKey: h.secretKey };
  // Route and deliver, returning the ids the webhook got.
  const deliver = async () => {
    await versions.refresh();
    await routeBatch(deps);
    await deliverDue(deps);
    return vendor.requests
      .flatMap((r) => r.body.batch.map((e: any) => e.messageId))
      .filter((id: string) => id.startsWith(w.ws));
  };
  const violations = async () => (await w.users.mia!.get(`${w.path}/violations`)).body.rules;
  return { ...w, publish, send, deliver, violations, versions, deps };
}

const track = (ws: string, id: string, event: string, properties: object, extra: object = {}) => ({
  type: "track",
  event,
  messageId: `${ws}-${id}`,
  userId: "u1",
  properties,
  ...extra,
});

test("B60 a flagged event is routed and recorded, a blocked one is kept in the raw log unrouted until replay finds it passes", async () => {
  const s = await shop({
    "Order Completed": { properties: revenue, onViolation: "flag" },
    "Lead Created": { properties: revenue, onViolation: "block" },
  });
  const s3 = testS3();
  const bucket = await freshBucket(s3);
  const from = new Date(Date.now() - 60_000).toISOString();
  await s.send([
    track(s.ws, "o1", "Order Completed", { revenue: "10" }),
    track(s.ws, "o2", "Order Completed", { revenue: 10 }),
    track(s.ws, "l1", "Lead Created", { revenue: "big" }),
  ]);
  const to = new Date(Date.now() + 60_000).toISOString();
  await flushRawLog({ db: h.t.db, s3, bucket, instance: "test" });
  expect(await s.deliver()).toEqual([`${s.ws}-o1`, `${s.ws}-o2`]);

  const rules = await s.violations();
  expect(rules.map((r: any) => [r.event, r.rule, r.action, r.total])).toEqual(
    expect.arrayContaining([
      ["Order Completed", "properties.revenue invalid_type", "flag", 1],
      ["Lead Created", "properties.revenue invalid_type", "block", 1],
    ]),
  );

  // Replay under the same plan leaves it blocked. Once the plan takes it, replay routes it.
  const replay = async () => {
    const r = await s.users.mia!.post(`${s.path}/replays`, { destinations: ["hook"], mode: "range", from, to });
    await runReplay({ ...s.deps, s3, bucket });
    return (await s.users.mia!.get(`${s.path}/replays/${r.body.replay.id}`)).body.replay.report;
  };
  expect(await replay()).toMatchObject({ blocked: 1 });
  expect(await s.deliver()).not.toContain(`${s.ws}-l1`);
  await s.publish({
    "Order Completed": { properties: revenue, onViolation: "flag" },
    "Lead Created": { onViolation: "block" },
  });
  expect(await replay()).toMatchObject({ blocked: 0 });
  expect(await s.deliver()).toContain(`${s.ws}-l1`);
});

test("B61 a track event the plan does not name follows the unplanned rule, and other types are never unplanned", async () => {
  const s = await shop({ "Order Completed": {}, "*": { unplanned: "allow" } });
  await s.send([track(s.ws, "a1", "Coupon Applied", {})]);
  expect(await s.deliver()).toEqual([`${s.ws}-a1`]);
  expect(await s.violations()).toEqual([]);

  await s.publish({ "Order Completed": {}, "*": { unplanned: "flag" } });
  await s.send([track(s.ws, "f1", "Coupon Applied", {})]);
  expect(await s.deliver()).toContain(`${s.ws}-f1`);
  expect((await s.violations()).map((r: any) => [r.event, r.rule, r.action])).toEqual([
    ["Coupon Applied", "unplanned", "flag"],
  ]);

  await s.publish({ "Order Completed": {}, "*": { unplanned: "block" } });
  await s.send([
    track(s.ws, "b1", "Coupon Applied", {}),
    track(s.ws, "b2", "Order Completed", {}),
    { type: "page", name: "Home", messageId: `${s.ws}-p1`, userId: "u1" },
    { type: "identify", messageId: `${s.ws}-i1`, userId: "u1" },
  ]);
  const got = await s.deliver();
  expect(got).not.toContain(`${s.ws}-b1`);
  expect(got).toEqual(expect.arrayContaining([`${s.ws}-b2`, `${s.ws}-p1`, `${s.ws}-i1`]));

  // B63: adding it to the plan settles it.
  expect(await s.violations()).toHaveLength(1);
  await s.publish({ "Order Completed": {}, "Coupon Applied": {}, "*": { unplanned: "block" } });
  expect(await s.violations()).toEqual([]);
});

test("B63 violations list by rule with a count per day and a sample payload without personal fields", async () => {
  const s = await shop({ "Order Completed": { properties: revenue } });
  const ip = { context: { ip: "203.0.113.9" } };
  await s.send([
    track(s.ws, "o1", "Order Completed", { revenue: "1" }, ip),
    track(s.ws, "o2", "Order Completed", { revenue: "2" }, ip),
    track(s.ws, "o3", "Order Completed", {}, ip),
  ]);
  // A repeat of an id already taken is not counted again.
  await s.send([track(s.ws, "o1", "Order Completed", { revenue: "1" }, ip)]);
  clock = new Date(Date.now() + 86_400_000);
  try {
    await s.send([track(s.ws, "o4", "Order Completed", { revenue: "4" }, ip)]);
    const rules = await s.violations();
    expect(rules).toHaveLength(1);
    const [r] = rules;
    expect(r).toMatchObject({
      event: "Order Completed",
      rule: "properties.revenue invalid_type",
      action: "flag",
      total: 4,
    });
    expect(r.days.map((d: any) => d.count)).toEqual([3, 1]);
    expect(r.sample).toMatchObject({ messageId: `${s.ws}-o4`, properties: { revenue: "4" } });
    expect(r.sample.context?.ip).toBeUndefined();
  } finally {
    clock = new Date();
  }
});

test("a plan schema outside the accepted JSON Schema keywords is refused when the draft is saved", async () => {
  const w = await h.workspace({ mia: { role: "marketer" } });
  const put = (properties: object) =>
    w.users.mia!.put(`${w.path}/draft`, { config: { v: 1, plan: { "Order Completed": { properties } } } });
  for (const bad of [
    { type: "object", properties: { id: { type: "string", pattern: "^a" } } },
    { type: "object", properties: { id: { $ref: "#/defs/id" } } },
    { type: "string" },
  ]) {
    const r = await put(bad);
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body)).toContain("plan.Order Completed.properties");
  }
  expect((await put(revenue)).status).toBe(200);
  const star = await w.users.mia!.put(`${w.path}/draft`, {
    config: { v: 1, plan: { "*": { unplanned: "flag", onViolation: "block" } } },
  });
  expect(star.status).toBe(422);
});
