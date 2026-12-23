import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, seedSource, via, type FakeVendor } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
beforeAll(async () => {
  vendor = await fakeVendor();
  h = await harness(undefined, via(vendor));
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

const meta = { module: "meta", settings: { pixelId: "1234567890" }, connection: "meta-main" };

async function shop() {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  await mia.put(`${path}/connections/meta-main`, { module: "meta", secrets: { accessToken: "EAAB".padEnd(30, "x") } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example", "user-agent": "Mozilla/5.0", cookie: "_ga=GA1.1.111.222" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [
        {
          type: "track",
          event: "Lead Created",
          messageId: "real-1",
          anonymousId: "a1",
          properties: { url: "https://shop.example/form" },
        },
      ],
    }),
  });
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date() });
  return { path, mia };
}

test("B127 test sends chosen events with the vendor's test code and shows its answer, and B137 under new event ids", async () => {
  const { path, mia } = await shop();
  await mia.put(`${path}/draft`, { config: { v: 1, destinations: { meta } } });

  const missing = await mia.post(`${path}/destinations/meta/test`, { eventIds: ["real-1"] });
  expect(missing.status).toBe(400);
  expect(missing.body.error.message).toContain("test code");

  vendor.respond({ status: 200, body: { events_received: 1, fbtrace_id: "Abc" } });
  const r = await mia.post(`${path}/destinations/meta/test`, { eventIds: ["real-1"], code: "TEST123" });
  expect(r.status).toBe(200);
  expect(r.body).toMatchObject({
    ok: true,
    results: [{ from: "real-1", event: "Lead Created", ok: true, response: { events_received: 1 } }],
  });
  const sent = vendor.requests.at(-1)!.body;
  expect(sent.test_event_code).toBe("TEST123");
  expect(sent.data[0]).toMatchObject({ event_name: "Lead" });
  expect(sent.data[0].event_id).not.toBe("real-1");
  expect(sent.data[0].event_id).toBe(r.body.results[0].eventId);
});

test("B127 a destination with no test facility shows that test is not available", async () => {
  const { path, mia } = await shop();
  await mia.put(`${path}/draft`, {
    config: { v: 1, destinations: { ph: { module: "posthog", settings: { apiKey: "phc_test" } } } },
  });
  const r = await mia.post(`${path}/destinations/ph/test`, {});
  expect(r.status).toBe(400);
  expect(r.body.error.message).toBe("PostHog has no test facility, so test is not available");
});

test("B127 a webhook test posts to its own URL, marked as a test", async () => {
  const { path, mia } = await shop();
  await mia.put(`${path}/draft`, {
    config: { v: 1, destinations: { zap: { module: "webhook", settings: { url: "https://hooks.example/ol" } } } },
  });
  vendor.respond({ status: 200, body: { status: "success" } });
  const r = await mia.post(`${path}/destinations/zap/test`, { eventIds: ["real-1"] });
  expect(r.body).toMatchObject({ ok: true, results: [{ event: "Lead Created", ok: true, response: { status: 200 } }] });
  const sent = vendor.requests.at(-1)!;
  expect(sent.path).toBe("/ol");
  expect(sent.headers["x-olanva-test"]).toBe("true");
  expect(sent.body).toMatchObject({
    test: true,
    batch: [{ event: "Lead Created", messageId: r.body.results[0].eventId }],
  });
});

test("B127 GA4 tests through its validation endpoint and shows what it would refuse", async () => {
  const { path, mia } = await shop();
  await mia.put(`${path}/connections/ga-main`, { module: "ga4", secrets: { apiSecret: "secret-123456" } });
  await mia.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: {
        ga: {
          module: "ga4",
          settings: { measurementId: "G-ABC123" },
          connection: "ga-main",
          events: { "*": { path: "server" } },
        },
      },
    },
  });
  vendor.respond({
    status: 200,
    body: {
      validationMessages: [
        { fieldPath: "events", description: "Event at index: [0] has invalid name.", validationCode: "NAME_INVALID" },
      ],
    },
  });
  const r = await mia.post(`${path}/destinations/ga/test`, { eventIds: ["real-1"] });
  expect(vendor.requests.at(-1)!.path).toBe("/debug/mp/collect?measurement_id=G-ABC123&api_secret=secret-123456");
  expect(vendor.requests.at(-1)!.body).toMatchObject({
    client_id: "GA1.1.111.222",
    events: [{ name: "generate_lead" }],
  });
  expect(r.body).toMatchObject({
    ok: false,
    results: [{ ok: false, error: { message: "Event at index: [0] has invalid name.", field: "events" } }],
  });
});

test("checking a connection reads the vendor with it, and a refused token names the field and the fix", async () => {
  const { path, mia } = await shop();
  await mia.put(`${path}/draft`, { config: { v: 1, destinations: { meta } } });
  vendor.respond({ status: 200, body: { id: "1234567890", name: "Shop pixel" } });
  const ok = await mia.post(`${path}/destinations/meta/check`);
  expect(ok.body).toEqual({ ok: true, message: "Connected to the dataset Shop pixel" });
  expect(vendor.requests.at(-1)!.path).toBe(`/v27.0/1234567890?fields=id,name&access_token=${"EAAB".padEnd(30, "x")}`);

  vendor.respond({
    status: 400,
    body: {
      error: { message: "Error validating access token: Session has expired", type: "OAuthException", code: 190 },
    },
  });
  const bad = await mia.post(`${path}/destinations/meta/check`);
  expect(bad.body).toMatchObject({
    ok: false,
    field: "accessToken",
    message: expect.stringContaining("Generate a new access token"),
  });
});
