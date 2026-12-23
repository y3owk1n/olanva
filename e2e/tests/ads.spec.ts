import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { and, eq, inArray } from "drizzle-orm";
import { catalogue } from "@olanva/destinations";
import { asSystem, cspReports, deliveries } from "@olanva/db";
import { fakeVendor, seedConfig, via, type FakeVendor } from "@olanva/testkit";
import { applyReceipts, deliverDue, routeBatch, VersionCache } from "@olanva/worker";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;
let vendor: FakeVendor;
const token = "EAAB".padEnd(30, "z");

// Meta's script, stood in for: it records each pixel call instead of sending it.
const FBEVENTS = `window.__fbq = [];
fbq.callMethod = function () { window.__fbq.push([].slice.call(arguments)); };
fbq.queue.forEach(function (a) { fbq.callMethod.apply(null, a); });
fbq.queue = [];`;

test.beforeAll(async () => {
  site = await startSite();
  vendor = await fakeVendor();
  const meta = {
    module: "meta",
    settings: { pixelId: "1234567890", accessToken: token },
    purposes: ["necessary"],
    events: { "Order Completed": { path: "both" } },
  };
  const tiktok = {
    module: "tiktok",
    settings: { pixelCode: "C9ABCDEF1234567890", accessToken: token },
    purposes: ["necessary"],
    events: { "Order Completed": { path: "both" } },
  };
  const chatgpt = {
    module: "chatgpt",
    settings: { pixelId: "px_123456", apiKey: token },
    purposes: ["necessary"],
    events: { "Order Completed": { path: "both" } },
  };
  const ga4 = {
    module: "ga4",
    settings: { measurementId: "G-ABC123", apiSecret: "secret-123456" },
    purposes: ["necessary"],
    events: { "Order Completed": {} },
  };
  const ads = {
    module: "google-ads",
    settings: {
      conversionId: "AW-123456789",
      conversionLabel: "AbC-dEf",
      customerId: "123-456-7890",
      conversionActionId: "987654321",
    },
    purposes: ["necessary"],
    events: { "Order Completed": { path: "browser" } },
  };
  // Sign ups go to a second pixel, only for the pro plan.
  const pro = {
    module: "meta",
    settings: { pixelId: "9999999999" },
    purposes: ["necessary"],
    events: { "Signed Up": { path: "browser", when: { path: "properties.plan", op: "equals", value: "pro" } } },
  };
  await seedConfig(
    site.t.db,
    site.workspaceId,
    1,
    { v: 1, destinations: { meta, tiktok, chatgpt, ga4, ads, pro } },
    new Date(Date.now() - 1000),
  );
  site.files.set("/", { type: "text/html", body: `<!doctype html><title>Shop</title>${snippet(site.writeKey)}` });
});
test.afterAll(async () => {
  await vendor.close();
  await site.close();
});

const loaded = (page: Page) =>
  page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));

test("B40 a both-path event goes through the pixel and the Conversions API under the same event id, and both deliveries are kept", async ({
  page,
}) => {
  await page.route("https://connect.facebook.net/**", (r) =>
    r.fulfill({ contentType: "application/javascript", body: FBEVENTS }),
  );
  // TikTok's script, stood in for by nothing: calls stay in the pixel's queue, where the test reads them.
  await page.route("https://analytics.tiktok.com/**", (r) =>
    r.fulfill({ contentType: "application/javascript", body: "" }),
  );
  await page.route("https://bzrcdn.openai.com/**", (r) =>
    r.fulfill({ contentType: "application/javascript", body: "" }),
  );
  let gtagLoads = 0;
  await page.route("https://www.googletagmanager.com/**", (r) => {
    gtagLoads++;
    return r.fulfill({ contentType: "application/javascript", body: "" });
  });
  const served: Promise<string>[] = [];
  page.on("response", (r) => void served.push(r.text().catch(() => "")));
  await page.goto(site.origin);
  await loaded(page);
  const id = await page.evaluate(() =>
    (window as unknown as { olanva: { track: (e: string, p: object) => string } }).olanva.track("Order Completed", {
      order_id: "o-1",
      revenue: 30,
      currency: "USD",
      email: " Ann@Shop.Example",
    }),
  );

  const calls = () => page.evaluate(() => (window as unknown as { __fbq?: unknown[][] }).__fbq ?? []);
  await expect
    .poll(calls, { timeout: 10_000 })
    .toContainEqual([
      "trackSingle",
      "1234567890",
      "Purchase",
      { value: 30, currency: "USD", order_id: "o-1" },
      { eventID: id },
    ]);
  // The pixel's own automatic events are off, and the token never reaches the page.
  expect(await calls()).toContainEqual(["set", "autoConfig", false, "1234567890"]);
  const tt = () =>
    page.evaluate(() =>
      (window as unknown as { ttq: { _i: Record<string, unknown[]> } }).ttq._i["C9ABCDEF1234567890"]!.slice(),
    );
  await expect
    .poll(tt)
    .toContainEqual(["track", "Purchase", { value: 30, currency: "USD", order_id: "o-1" }, { event_id: id }]);
  const gpt = () =>
    page.evaluate(() =>
      ((window as unknown as { oaiq?: { q: IArguments[] } }).oaiq?.q ?? []).map((a) => Array.from(a)),
    );
  await expect
    .poll(gpt)
    .toContainEqual([
      "measure",
      "order_created",
      { type: "contents", amount: 3000, currency: "USD" },
      { event_id: id },
    ]);
  expect((await gpt()).slice(0, 2)).toEqual([
    ["consent", true],
    ["init", { pixelId: "px_123456" }],
  ]);
  // GA4 is on the page only, by default, in a data layer of its own.
  const gtag = () =>
    page.evaluate(() =>
      ((window as unknown as { olDataLayer?: IArguments[] }).olDataLayer ?? []).map((a) => Array.from(a)),
    );
  await expect
    .poll(gtag)
    .toContainEqual(["event", "purchase", { currency: "USD", value: 30, transaction_id: "o-1", send_to: "G-ABC123" }]);
  expect(await gtag()).toContainEqual(["config", "G-ABC123", { send_page_view: false }]);
  expect(await page.evaluate(() => (window as unknown as { dataLayer?: unknown[] }).dataLayer?.length ?? 0)).toBe(0);
  // Google Ads shares the one Google tag, with the email hashed on the page (B46).
  await expect
    .poll(gtag)
    .toContainEqual([
      "event",
      "conversion",
      { send_to: "AW-123456789/AbC-dEf", transaction_id: "o-1", value: 30, currency: "USD" },
    ]);
  expect(await gtag()).toContainEqual([
    "set",
    "user_data",
    { sha256_email_address: createHash("sha256").update("ann@shop.example").digest("hex") },
  ]);
  expect(JSON.stringify(await gtag())).not.toMatch(/ann@shop/i);
  expect(gtagLoads).toBe(1);
  const bodies = await Promise.all(served);
  expect(bodies.some((b) => b.includes("1234567890"))).toBe(true);
  expect(bodies.some((b) => b.includes(token))).toBe(false);

  const versions = new VersionCache(site.t.db);
  await versions.refresh();
  const deps = {
    db: site.t.db,
    versions,
    catalogue,
    now: () => new Date(),
    secretKey: randomBytes(32),
    fetch: via(vendor),
  };
  const statuses = async () => {
    await routeBatch(deps);
    await deliverDue(deps);
    await applyReceipts(site.t.db, new Date());
    const rows = await asSystem(site.t.db, (tx) => tx.select().from(deliveries).where(eq(deliveries.eventId, id)));
    return Object.fromEntries(rows.map((r) => [`${r.destination} ${r.path}`, r.status]));
  };
  // An answer both take as success (TikTok needs code 0, Meta any 2xx).
  const ok = { status: 200, body: { code: 0, message: "OK", events_received: 1 } };
  vendor.respond(ok, ok, ok);
  await expect.poll(statuses, { timeout: 15_000 }).toEqual({
    "meta browser": "fired",
    "meta server": "sent",
    "tiktok browser": "fired",
    "tiktok server": "sent",
    "chatgpt browser": "fired",
    "chatgpt server": "sent",
    "ga4 browser": "fired",
    "ads browser": "fired",
  });
  const sent = vendor.requests.map((r) => (r.body.data ?? r.body.events)[0]);
  expect(sent).toContainEqual(expect.objectContaining({ event_name: "Purchase", event_id: id }));
  expect(sent).toContainEqual(expect.objectContaining({ event: "Purchase", event_id: id }));
  expect(sent).toContainEqual(expect.objectContaining({ type: "order_created", id }));
});

test("B133 a host a part needs that the site's CSP blocks is reported, named with the directive to add it to", async ({
  page,
}) => {
  site.files.set("/strict", {
    type: "text/html",
    body: `<!doctype html><title>Strict</title>${snippet(site.writeKey)}`,
    headers: { "content-security-policy": "script-src 'self' 'unsafe-inline'" },
  });
  await page.goto(`${site.origin}/strict`);
  await loaded(page);
  await page.evaluate(() =>
    (window as unknown as { olanva: { track: (e: string, p: object) => string } }).olanva.track("Order Completed", {
      order_id: "o-2",
      revenue: 1,
      currency: "USD",
    }),
  );
  const reports = () =>
    asSystem(site.t.db, (tx) =>
      tx
        .select({ destination: cspReports.destination, host: cspReports.host, directive: cspReports.directive })
        .from(cspReports)
        .where(eq(cspReports.workspaceId, site.workspaceId)),
    );
  await expect
    .poll(reports, { timeout: 10_000 })
    .toContainEqual({ destination: "meta", host: "connect.facebook.net", directive: "script-src" });
  expect(await reports()).toContainEqual({
    destination: "ga4",
    host: "www.googletagmanager.com",
    directive: "script-src",
  });
});

test("B138 an override's condition holds on the page too: a tag fires only for events that meet it", async ({
  page,
}) => {
  await page.route("https://connect.facebook.net/**", (r) =>
    r.fulfill({ contentType: "application/javascript", body: FBEVENTS }),
  );
  await page.goto(site.origin);
  await loaded(page);
  const [free, paid] = await page.evaluate(() => {
    const ol = (window as unknown as { olanva: { track: (e: string, p: object) => string } }).olanva;
    return [ol.track("Signed Up", { plan: "free" }), ol.track("Signed Up", { plan: "pro" })];
  });
  const calls = () =>
    page.evaluate(() =>
      ((window as unknown as { __fbq?: unknown[][] }).__fbq ?? []).filter(
        (c) => String(c[0]).startsWith("track") && c[1] === "9999999999",
      ),
    );
  await expect
    .poll(calls, { timeout: 10_000 })
    .toEqual([["trackSingle", "9999999999", "CompleteRegistration", {}, { eventID: paid }]]);

  const versions = new VersionCache(site.t.db);
  await versions.refresh();
  const statuses = async () => {
    await routeBatch({ db: site.t.db, versions, catalogue, now: () => new Date() });
    await applyReceipts(site.t.db, new Date());
    const rows = await asSystem(site.t.db, (tx) =>
      tx
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.destination, "pro"), inArray(deliveries.eventId, [free, paid]))),
    );
    return Object.fromEntries(rows.map((r) => [r.eventId === free ? "free" : "paid", r.skipReason ?? r.status]));
  };
  await expect.poll(statuses, { timeout: 15_000 }).toEqual({ free: "condition", paid: "fired" });
});

test("B368 Google's and OpenAI's tags are there on the page an ad opens, once allowed, and B56 Google Analytics hears what is allowed for ads", async ({
  page,
}) => {
  const own = await startSite();
  try {
    const ga4 = {
      module: "ga4",
      settings: { measurementId: "G-ABC123" },
      purposes: ["analytics"],
      events: { "Order Completed": {} },
    };
    const ads = {
      module: "google-ads",
      settings: {
        conversionId: "AW-123456789",
        conversionLabel: "AbC-dEf",
        customerId: "123-456-7890",
        conversionActionId: "987654321",
      },
      purposes: ["marketing"],
      events: { "Order Completed": { path: "browser" } },
    };
    const chatgpt = {
      module: "chatgpt",
      settings: { pixelId: "px_123456" },
      purposes: ["marketing"],
      events: { "Order Completed": { path: "browser" } },
    };
    await seedConfig(
      own.t.db,
      own.workspaceId,
      1,
      {
        v: 1,
        consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "api" } },
        destinations: { ga4, ads, chatgpt },
      },
      new Date(Date.now() - 1000),
    );
    own.files.set("/", { type: "text/html", body: `<!doctype html><title>Shop</title>${snippet(own.writeKey)}` });
    for (const host of ["www.googletagmanager.com", "bzrcdn.openai.com"])
      await page.route(`https://${host}/**`, (r) => r.fulfill({ contentType: "application/javascript", body: "" }));
    await page.goto(`${own.origin}/?gclid=G1`);
    await loaded(page);
    const gtag = () =>
      page.evaluate(() =>
        ((window as unknown as { olDataLayer?: IArguments[] }).olDataLayer ?? []).map((a) => Array.from(a)),
      );
    const consent = (p: string[]) =>
      page.evaluate(
        (p) => (window as unknown as { olanva: { consent(p: string[]): Promise<void> } }).olanva.consent(p),
        p,
      );
    await consent(["analytics"]);
    expect(await gtag()).toEqual([]);
    await page.evaluate(() =>
      (window as unknown as { olanva: { track(e: string, p: object): string } }).olanva.track("Order Completed", {
        order_id: "o-1",
        value: 5,
        currency: "USD",
      }),
    );
    await expect.poll(gtag).toContainEqual(["consent", "update", { analytics_storage: "granted" }]);
    await consent(["analytics", "marketing"]);
    // Nothing more happened, and the page's click is there for them to keep.
    await expect.poll(gtag).toContainEqual(["config", "AW-123456789", { send_page_view: false }]);
    expect(await gtag()).toContainEqual([
      "consent",
      "update",
      { analytics_storage: "granted", ad_storage: "granted", ad_user_data: "granted", ad_personalization: "granted" },
    ]);
    await expect.poll(() => page.evaluate(() => !!(window as unknown as { oaiq?: unknown }).oaiq)).toBe(true);
  } finally {
    await own.close();
  }
});
