import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, seedSource, type FakeVendor } from "@olanva/testkit";
import { deliverDue, routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let good: FakeVendor;
let missing: FakeVendor;
let s: Awaited<ReturnType<typeof setup>>;

async function setup() {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" }, vic: { role: "viewer" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await users.mia!.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: {
        good: { module: "webhook", settings: { url: good.url } },
        missing: { module: "webhook", settings: { url: missing.url } },
        ads: { module: "webhook", settings: { url: good.url }, purposes: ["marketing"] },
      },
    },
  });
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const deps = { db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey };
  const ingest = createIngest(h.t.db);
  await ingest.request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [
        {
          type: "track",
          event: "Order Completed",
          messageId: "o1",
          anonymousId: "a1",
          properties: { total: 42, order_id: "A-1001" },
        },
        { type: "page", messageId: "p1", anonymousId: "a1" },
        { type: "page", messageId: "p2", anonymousId: "a2", context: { consent: { purposes: ["marketing"] } } },
      ],
    }),
  });
  await routeBatch(deps);
  await deliverDue(deps);
  return { path, users };
}

beforeAll(async () => {
  h = await harness();
  good = await fakeVendor();
  missing = await fakeVendor();
  missing.respond(...Array.from({ length: 10 }, () => ({ status: 404 })));
  // Two destinations send here, side by side.
  good.respond({ status: 200, body: { received: 1 } }, { status: 200, body: { received: 1 } });
  s = await setup();
});
afterAll(async () => {
  await good.close();
  await missing.close();
  await h.close();
});

test("B34 one event shows each destination's status, the payload sent and the vendor's answer", async () => {
  const r = await s.users.vic!.get(`${s.path}/events/o1`);
  expect(r.status).toBe(200);
  expect(r.body.copies.map((c: any) => [c.source, c.configVersion])).toEqual([["web", 1]]);
  const by = Object.fromEntries(r.body.deliveries.map((d: any) => [d.destination, d]));
  expect(by.good).toMatchObject({
    status: "sent",
    label: "sent",
    payload: { event: "Order Completed", properties: { total: 42 } },
    response: { status: 200, body: { received: 1 } },
  });
  expect(by.missing.status).toBe("dead");
  expect(by.ads).toMatchObject({ status: "skipped", skipReason: "consent not granted for marketing" });
});

test("B263 for each event, how many reached each destination, and what became of the rest", async () => {
  const r = await s.users.vic!.get(`${s.path}/reach?days=7`);
  expect(r.status).toBe(200);
  expect(r.body.events.map((e: any) => [e.name, e.count])).toEqual([
    ["page", 2],
    ["Order Completed", 1],
  ]);
  const cell = (event: string, destination: string) =>
    r.body.cells.find((x: any) => x.event === event && x.destination === destination);
  expect(cell("Order Completed", "good")).toMatchObject({ sent: 1, failed: 0, held: [], problem: null });
  expect(cell("Order Completed", "missing")).toMatchObject({
    sent: 0,
    failed: 1,
    problem: { eventId: "o1", message: expect.any(String) },
  });
  // One visitor said yes to marketing and one didn't.
  expect(cell("page", "ads")).toMatchObject({ sent: 1, held: [{ purposes: ["marketing"], n: 1 }] });
  const { users } = await h.workspace({ zed: { role: "viewer" } });
  expect((await users.zed!.get(`${s.path}/reach`)).status).toBe(404);
});

test("B268 a tool that counts every event as a conversion gets only its purchase until others are named, however it is set up", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "owner" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await users.mia!.put(`${path}/connections/ads`, {
    module: "google-ads",
    secrets: {
      serviceAccountKey: JSON.stringify({
        client_email: "ol@p.iam.gserviceaccount.com",
        private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
          type: "pkcs8",
          format: "pem",
        }),
      }),
    },
  });
  const ads = (events?: object) => ({
    module: "google-ads",
    connection: "ads",
    settings: {
      conversionId: "AW-123456789",
      conversionLabel: "AbC-dEf",
      customerId: "123-456-7890",
      conversionActionId: "987654321",
    },
    ...(events && { events }),
  });
  const config = { v: 1, destinations: { plain: ads(), all: ads({ "*": {} }), leads: ads({ "Lead Created": {} }) } };
  expect((await users.mia!.put(`${path}/draft`, { config })).status).toBe(200);
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const batch = ["Order Completed", "Product Viewed", "Order Refunded", "Lead Created"].map((event, i) => ({
    type: "track",
    event,
    messageId: `g-${i}`,
    anonymousId: "a1",
  }));
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({ writeKey: web.writeKey, batch }),
  });
  await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey } as Parameters<
    typeof routeBatch
  >[0]);
  const { body } = await users.mia!.get(`${path}/reach`);
  expect(body.cells.map((x: any) => `${x.destination}: ${x.event}`).sort()).toEqual([
    "all: Order Completed",
    "leads: Lead Created",
    "plain: Order Completed",
  ]);
  // The page's own tag goes by the same list.
  const sdk = await (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  expect(sdk).not.toContain("Product Viewed");
});

test("B262 an event is off for one destination while every other still goes there", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "owner" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  const config = {
    v: 1,
    destinations: {
      hook: { module: "webhook", settings: { url: good.url }, events: { "*": {}, "Order Completed": { off: true } } },
    },
  };
  expect((await users.mia!.put(`${path}/draft`, { config })).status).toBe(200);
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const batch = ["Order Completed", "Brand New"].map((event, i) => ({
    type: "track",
    event,
    messageId: `off-${i}`,
    anonymousId: "a1",
  }));
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({ writeKey: web.writeKey, batch }),
  });
  await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey } as Parameters<
    typeof routeBatch
  >[0]);
  const { body } = await users.mia!.get(`${path}/reach`);
  expect(body.events.map((e: any) => e.name).sort()).toEqual(["Brand New", "Order Completed"]);
  expect(body.cells.map((x: any) => [x.event, x.destination])).toEqual([["Brand New", "hook"]]);
});

test("B234 one event lists each destination that took no copy, and why, by the version that routed it", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "owner" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  expect(
    (
      await users.mia!.put(`${path}/connections/lake`, {
        module: "postgres",
        secrets: { url: "postgres://lake@127.0.0.1:1/lake" },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await users.mia!.put(`${path}/connections/ads`, {
        module: "meta-audiences",
        secrets: { accessToken: "meta-token-0123456789abcdef" },
      })
    ).status,
  ).toBe(200);
  const hook = { module: "webhook", settings: { url: good.url } };
  const publish = async (destinations: Record<string, unknown>) => {
    const draft = (await users.mia!.get(`${path}/draft`)).body;
    const put = await users.mia!.put(`${path}/draft`, {
      config: { ...draft.config, destinations },
      revision: draft.revision,
    });
    expect(put.status).toBe(200);
    expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
  };
  const v1 = {
    all: hook,
    off: { ...hook, enabled: false },
    picky: { ...hook, events: { "Signed Up": {} } },
    lake: { module: "postgres", settings: {}, connection: "lake" },
    ads: {
      module: "meta-audiences",
      settings: { adAccountId: "act_1234567" },
      connection: "ads",
      purposes: ["marketing"],
    },
  };
  await publish(v1);
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [{ type: "track", event: "Order Completed", messageId: "n1", anonymousId: "a1" }],
    }),
  });
  // A visitor with an id changes their answer, which leaves a consent record.
  const answer = (purposes: string[], cookie = "") =>
    createIngest(h.t.db).request("/v1/consent", {
      method: "POST",
      headers: { origin: "https://shop.example", cookie },
      body: JSON.stringify({ writeKey: web.writeKey, purposes, signals: { cmp: "api", answered: true } }),
    });
  const first = await answer(["analytics"]);
  await answer(
    [],
    first.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  );
  await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey });
  // Turned on and added since. The event still answers by the version that routed it.
  await publish({ ...v1, off: hook, late: hook });

  const r = await users.mia!.get(`${path}/events/n1`);
  expect(r.body.deliveries.map((d: any) => d.destination)).toEqual(["all"]);
  expect(Object.fromEntries(r.body.notSent.map((n: any) => [n.destination, n.reason]))).toEqual({
    off: "It was turned off.",
    picky: "This event isn't one it sends.",
    lake: "It loads events in batches, only those its purposes allow.",
    ads: "It syncs audiences, not events.",
    late: "It was published after this event arrived.",
  });
  // A consent record updates the person and goes nowhere, so no destination is listed for it.
  const [c1] = (await users.mia!.get(`${path}/events?type=consent`)).body.events;
  const record = await users.mia!.get(`${path}/events/${c1.eventId}`);
  expect([record.body.deliveries, record.body.notSent]).toEqual([[], []]);
});

test("event search finds an event by visitor, event name, event id or order id", async () => {
  const find = async (q: string) =>
    ((await s.users.vic!.get(`${s.path}/events?q=${encodeURIComponent(q)}`)).body.events as { eventId: string }[]).map(
      (e) => e.eventId,
    );
  expect(await find("a1")).toEqual(["p1", "o1"]);
  expect(await find("Order Completed")).toEqual(["o1"]);
  expect(await find("p2")).toEqual(["p2"]);
  expect(await find("A-1001")).toEqual(["o1"]);
  expect(await find("nothing")).toEqual([]);
});

test("B132 a vendor error shows the vendor's message, the field it names and the module's fix", async () => {
  const r = await s.users.vic!.get(`${s.path}/events/o1`);
  const d = r.body.deliveries.find((x: any) => x.destination === "missing");
  expect(d.error).toMatchObject({
    message: "HTTP 404",
    status: 404,
    field: "url",
    fix: expect.stringMatching(/Check the destination's url/),
  });
});

test("B134 health counts events with a page's own id apart, as before consent, and not as visitors", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  const ephemeral = { ephemeral: true };
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [
        { type: "page", messageId: "t1", anonymousId: "a1" },
        { type: "page", messageId: "t2", anonymousId: "a1" },
        { type: "page", messageId: "t3", anonymousId: "a2" },
        { type: "page", messageId: "t4", anonymousId: "page-1", context: ephemeral },
        { type: "page", messageId: "t5", anonymousId: "page-2", context: ephemeral },
      ],
    }),
  });
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date() });
  const r = await users.mia!.get(`${path}/health`);
  expect(r.body.traffic["24h"]).toEqual({ events: 5, beforeConsent: 2, visitors: 2 });
});

test("B134 an id from a consent answer that the browser never sent back as ol_id is not a visitor", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  const ingest = createIngest(h.t.db);
  const headers = { origin: "https://shop.example" };
  // Cookies blocked: each page answers with no ol_id, and gets a new id.
  for (let i = 0; i < 3; i++) {
    const r = await ingest.request("/v1/consent", {
      method: "POST",
      headers,
      body: JSON.stringify({ writeKey: web.writeKey, purposes: ["analytics"], signals: { cmp: "api" } }),
    });
    const { anonymousId } = (await r.json()) as { anonymousId: string };
    const context = { consent: { purposes: ["necessary", "analytics"], signals: { cmp: "api" } } };
    await ingest.request("/v1/batch", {
      method: "POST",
      headers,
      body: JSON.stringify({
        writeKey: web.writeKey,
        batch: [{ type: "page", messageId: `nk${i}`, anonymousId, context }],
      }),
    });
  }
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date() });
  expect((await users.mia!.get(`${path}/health`)).body.traffic["24h"]).toEqual({
    events: 3,
    beforeConsent: 3,
    visitors: 0,
  });
});

test("B129 health counts deliveries per destination and path, with skips in plain words, adding up to events routed", async () => {
  const r = await s.users.vic!.get(`${s.path}/health`);
  const day = r.body.windows["24h"];
  expect(day.good.paths.server).toEqual({ total: 3, statuses: { sent: 3 }, skipped: {} });
  expect(day.missing.paths.server.statuses).toEqual({ dead: 3 });
  expect(day.ads.paths.server).toEqual({
    total: 3,
    statuses: { skipped: 2, sent: 1 },
    skipped: { "consent not granted for marketing": 2 },
  });
  expect(r.body.windows["7d"].good.paths.server.total).toBe(3);
});
