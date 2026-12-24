import { createHash, generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/catalogue";
import { asSystem, deliveries, events, sources } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import {
  fakeVendor,
  freshDatabase,
  seedConfig,
  seedSource,
  via,
  type FakeVendor,
  type TestDatabase,
} from "@olanva/testkit";
import { applyReceipts, deliverDue, routeBatch, settleRequests, VersionCache } from "../src/index.js";

let t: TestDatabase;
let now = new Date();
const clock = () => now;
const advance = (ms: number) => (now = new Date(now.getTime() + ms));
const vendors: FakeVendor[] = [];

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  for (const v of vendors) await v.close();
  await t.drop();
});

// A workspace with a browser source "web", a server source "api", a fake
// vendor, and config published an hour ago.
async function setup(config: (url: string) => unknown, extra: { version: number; at: Date; body: unknown }[] = []) {
  const web = await seedSource(t.db, "browser", ["https://shop.example"], undefined, "web");
  const api = await seedSource(t.db, "server", [], web.workspaceId, "api");
  const vendor = await fakeVendor();
  vendors.push(vendor);
  await seedConfig(t.db, web.workspaceId, 1, config(vendor.url), new Date(Date.now() - 3_600_000));
  for (const e of extra) await seedConfig(t.db, web.workspaceId, e.version, e.body, e.at);
  const versions = new VersionCache(t.db);
  await versions.refresh();
  const ingest = createIngest(t.db);
  const deps = {
    db: t.db,
    versions,
    catalogue,
    now: clock,
    secretKey: randomBytes(32),
    random: () => 1,
    fetch: via(vendor),
  };
  return {
    ws: web.workspaceId,
    apiSource: api.sourceId,
    vendor,
    web: (batch: unknown[]) =>
      ingest.request("/v1/batch", {
        method: "POST",
        headers: { origin: "https://shop.example" },
        body: JSON.stringify({ writeKey: web.writeKey, batch }),
      }),
    api: (batch: unknown[]) =>
      ingest.request("/v1/batch", {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
        body: JSON.stringify({ batch }),
      }),
    route: () => routeBatch(deps),
    deliver: () => deliverDue(deps),
    settle: () => settleRequests(deps),
    deliveries: () =>
      asSystem(t.db, (tx) =>
        tx.select().from(deliveries).where(eq(deliveries.workspaceId, web.workspaceId)).orderBy(asc(deliveries.id)),
      ),
  };
}

const hook = (url: string, extra: Record<string, unknown> = {}) => ({
  module: "webhook",
  settings: { url },
  purposes: ["necessary"],
  ...extra,
});
const track = (event: string, messageId: string, extra: Record<string, unknown> = {}) => ({
  type: "track",
  event,
  messageId,
  anonymousId: "a1",
  ...extra,
});

test("B30 each event gets one delivery per destination and path, and a skip names its reason", async () => {
  const s = await setup((url) => ({
    v: 1,
    destinations: { hook: hook(url), ads: hook(url, { purposes: ["marketing"] }) },
  }));
  await s.web([track("Order Completed", "b30")]);
  await s.route();
  const rows = async () => (await s.deliveries()).map((d) => [d.destination, d.path, d.status, d.skipReason]).sort();
  expect(await rows()).toEqual([
    ["ads", "server", "skipped", "consent not granted for marketing"],
    ["hook", "server", "pending", null],
  ]);
  await s.deliver();
  expect((await rows()).map((r) => r[2])).toEqual(["skipped", "sent"]);
  expect(s.vendor.requests).toHaveLength(1);
});

test("B24 a server event with no request and no consent is routed under necessary only", async () => {
  const s = await setup((url) => ({
    v: 1,
    destinations: { hook: hook(url), stats: hook(url, { purposes: ["analytics"] }) },
  }));
  await s.api([{ type: "track", event: "Order Paid", messageId: "b24", userId: "u1" }]);
  await s.route();
  expect((await s.deliveries()).map((d) => [d.destination, d.status, d.skipReason]).sort()).toEqual([
    ["hook", "pending", null],
    ["stats", "skipped", "consent not granted for analytics"],
  ]);
});

test("B204 a browser event's consent signals reach the destination unchanged", async () => {
  const s = await setup((url) => ({ v: 1, destinations: { hook: hook(url, { purposes: ["analytics"] }) } }));
  const consent = {
    purposes: ["necessary", "analytics"],
    signals: {
      cmp: "tcf",
      tcf: "CQ-abc",
      gpp: "DBABLA~BVQqAAAAAgA.QA",
      gcm: { analytics_storage: "granted" },
      gpc: true,
    },
  };
  await s.web([track("Signed Up", "b204", { context: { consent } })]);
  await s.route();
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(1);
  const sent = s.vendor.requests[0]!.body as { batch: { context: { consent: unknown } }[] };
  expect(sent.batch[0]!.context.consent).toEqual(consent);
});

test("B31 a retryable failure retries with growing gaps for 24 hours, then is dead", async () => {
  const s = await setup((url) => ({ v: 1, destinations: { hook: hook(url) } }));
  s.vendor.respond(...Array.from({ length: 200 }, () => ({ status: 503 })));
  await s.web([track("Order Completed", "b31")]);
  await s.route();
  const start = now.getTime();
  const gaps: number[] = [];
  for (let i = 0; i < 100; i++) {
    await s.deliver();
    const [d] = await s.deliveries();
    if (d!.status === "dead") break;
    expect(d!.status).toBe("retrying");
    gaps.push(d!.nextAt!.getTime() - now.getTime());
    now = d!.nextAt!;
  }
  const [d] = await s.deliveries();
  expect(d!.status).toBe("dead");
  expect(gaps[1]!).toBeGreaterThan(gaps[0]!);
  expect(now.getTime() - start).toBeLessThanOrEqual(24 * 3_600_000);
  expect(now.getTime() - start).toBeGreaterThan(20 * 3_600_000);
});

test("B32 a permanent vendor error goes to dead without a retry", async () => {
  const s = await setup((url) => ({ v: 1, destinations: { hook: hook(url) } }));
  s.vendor.respond({ status: 400, body: { error: { message: "bad field" } } });
  await s.web([track("Order Completed", "b32")]);
  await s.route();
  await s.deliver();
  const [d] = await s.deliveries();
  expect(d).toMatchObject({ status: "dead", attempts: 1, lastError: { message: "bad field", status: 400 } });
  advance(3_600_000);
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(1);
});

test("B33 a 429 with Retry-After holds the destination's deliveries until then", async () => {
  const s = await setup((url) => ({ v: 1, destinations: { hook: hook(url) } }));
  s.vendor.respond({ status: 429, headers: { "retry-after": "120" } });
  await s.web(Array.from({ length: 150 }, (_, i) => track("Order Completed", `b33-${i}`)));
  await s.route();
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(1);
  await s.web([track("Order Completed", "b33-late")]);
  await s.route();
  advance(60_000);
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(1);
  advance(61_000);
  await s.deliver();
  expect(s.vendor.requests.map((r) => r.body.batch.length)).toEqual([100, 100, 51]);
  expect(new Set((await s.deliveries()).map((d) => d.status))).toEqual(new Set(["sent"]));
});

test("B35 a destination gets batches no larger than its module's batchSize", async () => {
  const s = await setup((url) => ({ v: 1, destinations: { hook: hook(url) } }));
  await s.web(Array.from({ length: 250 }, (_, i) => track("Product Viewed", `b35-${i}`)));
  await s.route();
  await s.deliver();
  expect(s.vendor.requests.map((r) => r.body.batch.length)).toEqual([100, 100, 50]);
});

test("B37 an event is routed under the version in force when it arrived, and records it", async () => {
  const s = await setup(
    (url) => ({ v: 1, destinations: { old: hook(url) } }),
    [
      {
        version: 2,
        at: new Date(Date.now() + 3_600_000),
        body: { v: 1, destinations: { next: hook("https://next.example/hook") } },
      },
    ],
  );
  await s.web([track("Order Completed", "b37")]);
  await s.route();
  const [ev] = await asSystem(t.db, (tx) =>
    tx
      .select()
      .from(events)
      .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, "b37"))),
  );
  expect(ev!.configVersion).toBe(1);
  expect((await s.deliveries()).map((d) => [d.destination, d.configVersion])).toEqual([["old", 1]]);
});

test("B27 with routeFrom the server copy is used, the browser copy is a duplicate, and a missing copy falls back", async () => {
  const s = await setup((url) => ({
    v: 1,
    plan: { "Order Completed": { routeFrom: "api", wait: "10m" } },
    destinations: { hook: hook(url) },
  }));

  // The browser copy arrives first and waits for the backend's.
  await s.web([track("Order Completed", "b27-a", { properties: { total: 10 } })]);
  await s.route();
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(0);
  await s.api([track("Order Completed", "b27-a", { userId: "u1", properties: { total: 99 } })]);
  await s.route();
  await s.deliver();
  expect(s.vendor.requests.map((r) => r.body.batch[0].properties.total)).toEqual([99]);

  // The backend's copy never comes: the browser copy goes after the wait.
  await s.web([track("Order Completed", "b27-b", { properties: { total: 5 } })]);
  await s.route();
  advance(10 * 60_000 + 1000);
  await s.deliver();
  expect(s.vendor.requests.map((r) => r.body.batch[0].properties.total)).toEqual([99, 5]);

  // No routeFrom: the first copy wins.
  await s.api([track("Lead Created", "b27-c", { userId: "u1" })]);
  await s.web([track("Lead Created", "b27-c")]);
  await s.route();
  await s.deliver();

  const rows = (await s.deliveries()).map((d) => [d.eventId, d.status, d.skipReason, d.fallback]);
  expect(rows).toEqual([
    ["b27-a", "skipped", "duplicate", false],
    ["b27-a", "sent", null, false],
    ["b27-b", "sent", null, true],
    ["b27-c", "sent", null, false],
    ["b27-c", "skipped", "duplicate", false],
  ]);
});

test("B30 a browser delivery with no receipt within 24 hours is unconfirmed", async () => {
  const s = await setup(() => ({
    v: 1,
    destinations: {
      ph: { module: "posthog", settings: { apiKey: "phc_x" }, events: { "Order Completed": { path: "browser" } } },
    },
  }));
  await s.web([track("Order Completed", "b30-browser")]);
  await s.route();
  await applyReceipts(t.db, now);
  expect((await s.deliveries()).map((d) => [d.path, d.status])).toEqual([["browser", "pending"]]);
  await applyReceipts(t.db, new Date(now.getTime() + 25 * 3_600_000));
  expect((await s.deliveries()).map((d) => [d.path, d.status])).toEqual([["browser", "unconfirmed"]]);
});

test("B203 an event rule's as renames a track event for that destination on the server path", async () => {
  const s = await setup((url) => ({
    v: 1,
    destinations: { hook: hook(url, { events: { "Order Completed": { as: "purchase" } } }) },
  }));
  await s.web([track("Order Completed", "as-1")]);
  await s.route();
  await s.deliver();
  expect(s.vendor.requests.map((r) => r.body.batch[0].event)).toEqual(["purchase"]);
});

const meta = {
  module: "meta",
  settings: { pixelId: "1234567890", accessToken: "EAAB".padEnd(30, "x") },
  purposes: ["necessary"],
};

test("B41 and B46 Meta gets the event id and visitor context as they are, and email and phone only hashed", async () => {
  const s = await setup(() => ({ v: 1, destinations: { meta } }));
  await s.api([
    track("Order Completed", "b41", {
      userId: "u1",
      properties: { revenue: 10, currency: "USD" },
      traits: { email: "Ann@Shop.Example", phone: "+1 415 555 0123" },
      context: { ip: "203.0.113.9", userAgent: "Mozilla/5.0", page: { url: "https://shop.example/thanks" } },
    }),
  ]);
  await s.route();
  await s.deliver();
  const [r] = s.vendor.requests;
  expect(r!.path).toBe(`/v27.0/1234567890/events?access_token=${meta.settings.accessToken}`);
  expect(r!.body.data[0]).toMatchObject({
    event_name: "Purchase",
    event_id: "b41",
    user_data: {
      client_ip_address: "203.0.113.9",
      client_user_agent: "Mozilla/5.0",
      em: expect.stringMatching(/^[0-9a-f]{64}$/),
      ph: expect.stringMatching(/^[0-9a-f]{64}$/),
    },
  });
  expect(r!.raw).not.toMatch(/ann@shop|555.?0123/i);
  expect((await s.deliveries())[0]).toMatchObject({ status: "sent" });
});

test("B135 a payload that fails the module's validate is not sent and goes to dead with the field named", async () => {
  const s = await setup(() => ({ v: 1, destinations: { meta } }));
  await s.api([track("Order Completed", "b135", { properties: { revenue: 10 }, context: { ip: "203.0.113.9" } })]);
  await s.route();
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(0);
  expect((await s.deliveries())[0]).toMatchObject({
    status: "dead",
    lastError: {
      field: "custom_data.value",
      message: expect.stringContaining("a purchase needs a value and a currency"),
    },
  });
});

test("B45 a phone with no country of its own is read in the source's default country before hashing", async () => {
  const s = await setup(() => ({ v: 1, destinations: { meta } }));
  await asSystem(t.db, (tx) => tx.update(sources).set({ country: "GB" }).where(eq(sources.id, s.apiSource)));
  await s.api([
    track("Signed Up", "b45", {
      traits: { phone: "07700 900123", email: " Bo@Shop.Example " },
      context: { ip: "203.0.113.9" },
    }),
  ]);
  await s.route();
  await s.deliver();
  const sha = (v: string) => createHash("sha256").update(v).digest("hex");
  expect(s.vendor.requests[0]!.body.data[0].user_data).toMatchObject({
    ph: sha("447700900123"),
    em: sha("bo@shop.example"),
  });
});

test("B44 Google Ads gets the click ids the event has and hashed user data, signed in with the service account key", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = JSON.stringify({
    client_email: "ol@p.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  const ads = {
    module: "google-ads",
    settings: {
      conversionId: "AW-123456789",
      conversionLabel: "AbC-dEf",
      customerId: "123-456-7890",
      conversionActionId: "987654321",
      serviceAccountKey: key,
    },
    purposes: ["necessary"],
  };
  const s = await setup(() => ({ v: 1, destinations: { ads } }));
  s.vendor.respond(
    { status: 200, body: { access_token: "tok-1", expires_in: 3600 } },
    { status: 200, body: { requestId: "r1" } },
  );
  await s.api([
    track("Order Completed", "b44", {
      traits: { email: "Ann@Shop.Example" },
      properties: { order_id: "o-44", revenue: 5, currency: "USD" },
      context: { clickIds: { gbraid: "GB1", fbclid: "x" } },
    }),
  ]);
  await s.route();
  await s.deliver();
  const [token, ingest] = s.vendor.requests;
  expect(token!.path).toBe("/token");
  const assertion = new URLSearchParams(token!.raw).get("assertion")!;
  const [head, claims, sig] = assertion.split(".");
  expect(verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
  expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toMatchObject({
    iss: "ol@p.iam.gserviceaccount.com",
    scope: "https://www.googleapis.com/auth/datamanager",
  });
  expect(ingest!.path).toBe("/v1/events:ingest");
  expect(ingest!.headers["authorization"]).toBe("Bearer tok-1");
  expect(ingest!.body).toMatchObject({
    destinations: [
      { operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" }, productDestinationId: "987654321" },
    ],
    encoding: "HEX",
    events: [
      {
        transactionId: "o-44",
        adIdentifiers: { gbraid: "GB1" },
        userData: {
          userIdentifiers: [{ emailAddress: createHash("sha256").update("ann@shop.example").digest("hex") }],
        },
      },
    ],
  });
  expect(ingest!.body.validateOnly).toBeUndefined();
  expect(ingest!.raw).not.toContain("fbclid");
  expect((await s.deliveries())[0]).toMatchObject({ status: "sent" });
});

test("B138 an override's field rules set vendor fields before hashing, and its condition skips the rest", async () => {
  const fields = [
    { to: "custom_data.value", from: "properties.total_cents", transforms: [{ op: "divide", by: 100 }] },
    { to: "custom_data.currency", value: "EUR" },
    { to: "user_data.em", from: "properties.contact" },
  ];
  const s = await setup(() => ({
    v: 1,
    destinations: {
      meta: { ...meta, events: { "Order Completed": { when: { path: "properties.test", op: "missing" }, fields } } },
    },
  }));
  await s.api([
    track("Order Completed", "d21-a", {
      properties: { total_cents: 1999, contact: "Bo@Shop.Example" },
      context: { ip: "203.0.113.9" },
    }),
    track("Order Completed", "d21-b", { properties: { total_cents: 5, test: true }, context: { ip: "203.0.113.9" } }),
  ]);
  await s.route();
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(1);
  const [sent] = s.vendor.requests[0]!.body.data;
  expect(sent.custom_data).toMatchObject({ value: 19.99, currency: "EUR" });
  expect(sent.user_data.em).toBe(createHash("sha256").update("bo@shop.example").digest("hex"));
  const rows = await s.deliveries();
  expect(rows.find((d) => d.eventId === "d21-b")).toMatchObject({ status: "skipped", skipReason: "condition" });
});

test("B363 a sale carries the email its buyer gave before, and a server's sale the page or at least the site it was on", async () => {
  const s = await setup(() => ({
    v: 1,
    consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "none", granted: [] } },
    destinations: { meta },
  }));
  const yes = { consent: { purposes: ["necessary", "analytics", "marketing"], signals: { answered: true } } };
  const visitor = { ...yes, ip: "203.0.113.9", userAgent: "Mozilla/5.0" };
  const sale = (id: string, context: object, extra: object = {}) =>
    track("Order Completed", id, { userId: "u-363", properties: { revenue: 10, currency: "USD" }, context, ...extra });
  await s.web([
    {
      type: "identify",
      messageId: "b363-0",
      anonymousId: "a363",
      userId: "u-363",
      traits: { email: "Ann@Shop.Example" },
      context: yes,
    },
  ]);
  await s.web([sale("b363-1", { ...yes, page: { url: "https://shop.example/thanks" } }, { anonymousId: "a363" })]);
  await s.api([
    sale("b363-2", visitor),
    sale("b363-3", { ...visitor, offline: "store" }),
    sale("b363-4", { ...visitor, page: { url: "https://shop.example/paid" } }),
  ]);
  await s.route();
  await s.deliver();
  const got = new Map(s.vendor.requests.flatMap((r) => r.body.data as any[]).map((e) => [e.event_id, e]));
  const em = createHash("sha256").update("ann@shop.example").digest("hex");
  expect([1, 2, 3, 4].map((n) => got.get(`b363-${n}`).user_data.em)).toEqual([em, em, em, em]);
  expect([2, 3, 4].map((n) => [got.get(`b363-${n}`).action_source, got.get(`b363-${n}`).event_source_url])).toEqual([
    ["website", "https://shop.example/"],
    ["physical_store", undefined],
    ["website", "https://shop.example/paid"],
  ]);
});

test("B365 events wait up to three days for a new key when the tool turns the old one away, and nothing hammers it", async () => {
  const s = await setup(() => ({ v: 1, destinations: { meta } }));
  const refused = { status: 400, body: { error: { message: "Session has expired", code: 190 } } };
  s.vendor.respond(refused, refused);
  await s.api(Array.from({ length: 20 }, (_, i) => track("Signed Up", `b365-${i}`, { userId: `u${i}` })));
  await s.route();
  await s.deliver();
  // Once for all of them, and not each alone.
  expect(s.vendor.requests).toHaveLength(1);
  expect(new Set((await s.deliveries()).map((d) => d.status))).toEqual(new Set(["retrying"]));
  advance(30 * 3_600_000);
  await s.deliver();
  expect(s.vendor.requests).toHaveLength(2);
  advance(16 * 60_000);
  await s.deliver();
  expect(new Set((await s.deliveries()).map((d) => d.status))).toEqual(new Set(["sent"]));
});

test("B367 what Google throws away after taking it is shown as not delivered, with why, and one bad event takes no others with it", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = JSON.stringify({
    client_email: "late@p.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  const s = await setup(() => ({
    v: 1,
    destinations: {
      ads: {
        module: "google-ads",
        settings: {
          conversionId: "AW-123456789",
          conversionLabel: "AbC-dEf",
          customerId: "123-456-7890",
          conversionActionId: "987654321",
          serviceAccountKey: key,
        },
        purposes: ["necessary"],
      },
    },
  }));
  const refused = {
    error: {
      status: "INVALID_ARGUMENT",
      message: "bad",
      details: [{ fieldViolations: [{ field: "events.events[1].event_timestamp", description: "too old" }] }],
    },
  };
  s.vendor.respond(
    { status: 200, body: { access_token: "tok", expires_in: 3600 } },
    { status: 400, body: refused },
    { status: 200, body: { requestId: "r-late" } },
  );
  await s.api(
    [0, 1, 2, 3].map((i) =>
      track("Order Completed", `b367-${i}`, {
        userId: `u${i}`,
        traits: { email: `p${i}@shop.example` },
        properties: { order_id: `L-${i}`, revenue: 5, currency: "USD" },
      }),
    ),
  );
  await s.route();
  await s.deliver();
  const state = async () =>
    Object.fromEntries(
      (await s.deliveries()).map((d) => [
        d.eventId,
        [d.status, (d.lastError as { message?: string } | null)?.message ?? null],
      ]),
    );
  expect(s.vendor.requests).toHaveLength(3);
  expect(await state()).toMatchObject({
    "b367-0": ["sent", null],
    "b367-1": ["dead", expect.stringContaining("too old")],
    "b367-2": ["sent", null],
    "b367-3": ["sent", null],
  });

  // Not asked at once, and asked again while Google is still at it.
  await s.settle();
  expect(s.vendor.requests).toHaveLength(3);
  advance(31 * 60_000);
  s.vendor.respond({ status: 200, body: { requestStatusPerDestination: [{ requestStatus: "PROCESSING" }] } });
  await s.settle();
  advance(31 * 60_000);
  const counts = [
    { recordCount: "1", reason: "PROCESSING_ERROR_REASON_INVALID_GCLID", recordIndices: [1] },
    { recordCount: "1", reason: "PROCESSING_ERROR_REASON_DUPLICATE_TRANSACTION_ID", recordIndices: [2] },
  ];
  s.vendor.respond(
    { status: 200, body: { access_token: "tok", expires_in: 3600 } },
    {
      status: 200,
      body: { requestStatusPerDestination: [{ requestStatus: "PARTIAL_SUCCESS", errorInfo: { errorCounts: counts } }] },
    },
  );
  await s.settle();
  expect(s.vendor.requests.at(-1)!.path).toBe("/v1/requestStatus:retrieve?requestId=r-late");
  expect(await state()).toMatchObject({
    "b367-0": ["sent", null],
    "b367-2": ["dead", "Google couldn't read the click id"],
    "b367-3": ["sent", null],
  });
  const asked = s.vendor.requests.length;
  advance(31 * 60_000);
  await s.settle();
  expect(s.vendor.requests).toHaveLength(asked);
});

test("B367 however many requests wait for what became of them, each is asked about", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = JSON.stringify({
    client_email: "many@p.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  const s = await setup(() => ({
    v: 1,
    destinations: {
      ads: {
        module: "google-ads",
        settings: {
          conversionId: "AW-123456789",
          conversionLabel: "AbC-dEf",
          customerId: "123-456-7890",
          conversionActionId: "987654321",
          serviceAccountKey: key,
        },
        purposes: ["necessary"],
      },
    },
  }));
  s.vendor.respond(
    { status: 200, body: { access_token: "tok", expires_in: 3600 } },
    { status: 200, body: { requestId: "r" } },
  );
  await s.api(
    Array.from({ length: 250 }, (_, i) =>
      track("Order Completed", `many-${i}`, { userId: `u${i}`, traits: { email: `p${i}@shop.example` } }),
    ),
  );
  while ((await s.route()) > 0);
  await s.deliver();
  // As if each had left on its own.
  await asSystem(t.db, (tx) =>
    tx
      .update(deliveries)
      .set({ response: sql`${deliveries.response} || jsonb_build_object('requestId', 'r-' || ${deliveries.id})` })
      .where(and(eq(deliveries.workspaceId, s.ws), eq(deliveries.status, "sent"))),
  );
  advance(31 * 60_000);
  s.vendor.respond({ status: 200, body: { access_token: "tok", expires_in: 3600 } });
  await s.settle();
  const asked = s.vendor.requests.filter((r) => r.path.startsWith("/v1/requestStatus:retrieve"));
  expect(new Set(asked.map((r) => r.path)).size).toBe(250);
});
