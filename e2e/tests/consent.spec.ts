import { randomBytes } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { catalogue } from "@olanva/catalogue";
import { asSystem, deliveries, events } from "@olanva/db";
import { createOlanva } from "@olanva/server";
import { fakeVendor, seedConfig, seedSource, type FakeVendor } from "@olanva/testkit";
import { deliverDue, routeBatch, VersionCache } from "@olanva/worker";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;
let hook: FakeVendor;
let ph: FakeVendor;
let server: ReturnType<typeof createOlanva>;
// The collector's clock, moved forward by tests.
let skew = 0;

test.beforeAll(async () => {
  site = await startSite({ now: () => new Date(Date.now() + skew) });
  hook = await fakeVendor();
  ph = await fakeVendor();
  const config = {
    v: 1,
    consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "api" } },
    identity: { purpose: "analytics", clickIds: { purpose: "marketing", param: "gc" } },
    destinations: {
      hook: { module: "webhook", settings: { url: hook.url }, purposes: ["analytics"] },
      ph: {
        module: "posthog",
        settings: { host: new URL(ph.url).origin, apiKey: "phc_e2e" },
        purposes: ["analytics"],
        events: { "Order Completed": { path: "browser" } },
      },
    },
  };
  await seedConfig(site.t.db, site.workspaceId, 1, config, new Date(Date.now() - 1000));
  const api = await seedSource(site.t.db, "server", [], site.workspaceId, "api");
  server = createOlanva({
    endpoint: `${site.origin}/_e`,
    writeKey: api.writeKey,
    secret: api.secret,
    flushInterval: 50,
  });
  // The site's backend tracks with the browser's identity (B20).
  site.backend.set("/api/order", async (req) => {
    server.fromRequest(req).track("Order Paid", { total: 42 });
    await server.flush();
    return new Response("ok");
  });
  for (const path of ["/", "/next"])
    site.files.set(path, { type: "text/html", body: `<!doctype html><title>Shop</title>${snippet(site.writeKey)}` });
});
test.afterEach(() => {
  skew = 0;
});
test.afterAll(async () => {
  await hook.close();
  await ph.close();
  await site.close();
});

type Fw = { consent(p: string[]): Promise<void>; track(e: string, p?: object): string };
const ol = (page: Page) => ({
  consent: (p: string[]) => page.evaluate((p) => (window as unknown as { olanva: Fw }).olanva.consent(p), p),
  track: (e: string) => page.evaluate((e) => (window as unknown as { olanva: Fw }).olanva.track(e), e),
});
const open = async (page: Page, path: string) => {
  await page.goto(`${site.origin}${path}`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
};
const route = async () => {
  const versions = new VersionCache(site.t.db);
  await versions.refresh();
  const deps = { db: site.t.db, versions, catalogue, now: () => new Date(), secretKey: randomBytes(32) };
  await routeBatch(deps);
  await deliverDue(deps);
};
// Routed first, since events reach the table through the router.
const stored = async (ids: string[]) => {
  await route();
  const rows = await asSystem(site.t.db, (tx) => tx.select().from(events));
  return rows.filter((r) => ids.includes(r.eventId));
};
const cookies = async (context: BrowserContext) =>
  Object.fromEntries((await context.cookies()).map((c) => [c.name, c]));
const decoded = (value: string) => JSON.parse(Buffer.from(value.slice(2), "base64url").toString());
const delivery = async (eventId: string, destination: string) =>
  (
    await asSystem(site.t.db, (tx) =>
      tx
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.eventId, eventId), eq(deliveries.destination, destination))),
    )
  )[0];

test("B5 a granted identity purpose sets ol_id, the next page and the backend use its id, and the destinations that need it get the events", async ({
  page,
  context,
}) => {
  const answers: string[] = [];
  page.on("response", (r) => r.url().endsWith("/v1/consent") && answers.push(r.headers()["cache-control"] ?? ""));
  await open(page, "/");
  await ol(page).consent(["analytics"]);
  const first = await ol(page).track("Order Completed");
  const c = await cookies(context);
  expect(c["ol_id"]).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(c["ol_id"]!.expires - Date.now() / 1000).toBeGreaterThan(399 * 24 * 3600);
  expect(c["ol_consent"]).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax" });
  expect(answers).toEqual(["private, no-store"]);

  await open(page, "/next");
  await ol(page).consent(["analytics"]);
  const second = await ol(page).track("Product Viewed");
  await page.evaluate(() => fetch("/api/order", { method: "POST" }));
  await expect.poll(async () => (await stored([first, second])).length, { timeout: 10_000 }).toBe(2);
  const rows = await asSystem(site.t.db, (tx) => tx.select().from(events));
  const id = rows.find((r) => r.eventId === first)!.anonymousId;
  expect(rows.map((r) => [r.name ?? r.type, r.anonymousId, r.ephemeral])).toEqual(
    expect.arrayContaining([
      ["Order Completed", id, false],
      ["Product Viewed", id, false],
      ["Order Paid", id, false],
    ]),
  );

  await expect.poll(() => ph.requests.length, { timeout: 10_000 }).toBe(1);
  expect((ph.requests[0]!.body as { distinct_id: string }).distinct_id).toBe(id);
  await route();
  const sent = hook.requests.flatMap((r) => (r.body as { batch: { event?: string; anonymousId: string }[] }).batch);
  expect(sent.map((e) => [e.event ?? "page", e.anonymousId])).toEqual(
    expect.arrayContaining([
      ["Order Completed", id],
      ["Order Paid", id],
    ]),
  );
});

test("B5 a denial sets no ol_id, events carry an ephemeral id, and a destination that needs the purpose skips them", async ({
  page,
  context,
}) => {
  await open(page, "/");
  await ol(page).consent([]);
  const id = await ol(page).track("Signed Up");
  expect((await cookies(context))["ol_id"]).toBeUndefined();
  await expect.poll(async () => (await stored([id])).length, { timeout: 10_000 }).toBe(1);
  expect((await stored([id]))[0]).toMatchObject({ ephemeral: true });
  await route();
  const [d] = await asSystem(site.t.db, (tx) =>
    tx
      .select()
      .from(deliveries)
      .where(and(eq(deliveries.eventId, id), eq(deliveries.destination, "hook"))),
  );
  expect(d).toMatchObject({ status: "skipped", skipReason: "consent not granted for analytics" });
});

test("B13 a consent answer that changes consent sets ol_consent, and a withdrawal reaches it with no event to send", async ({
  page,
  context,
}) => {
  await open(page, "/");
  await ol(page).consent(["analytics"]);
  const before = await cookies(context);
  expect(decoded(before["ol_consent"]!.value)).toMatchObject({ p: ["necessary", "analytics"], cv: "1" });
  await ol(page).consent([]);
  const after = await cookies(context);
  expect(decoded(after["ol_consent"]!.value).p).toEqual(["necessary"]);
  expect(after["ol_id"]).toBeUndefined();
});

test("B55 a withdrawal applies to every event after it on both paths, and to none before it", async ({ page }) => {
  await open(page, "/");
  await ol(page).consent(["analytics"]);
  const kept = await ol(page).track("Signed Up");
  await ol(page).consent([]);
  const after = await ol(page).track("Signed Up");
  await page.evaluate(() => fetch("/api/order", { method: "POST" }));
  await expect.poll(async () => (await stored([kept, after])).length, { timeout: 10_000 }).toBe(2);
  expect(await delivery(kept, "hook")).toMatchObject({ status: "sent" });
  // Sent before the withdrawal, under the cookie it was tracked with.
  expect((await stored([kept]))[0]).toMatchObject({ ephemeral: false });
  expect(await delivery(after, "hook")).toMatchObject({ status: "skipped" });
  // The backend's event, sent with the cookie the withdrawal left.
  await route();
  const rows = await asSystem(site.t.db, (tx) => tx.select().from(events).where(eq(events.name, "Order Paid")));
  const last = rows.sort((a, b) => a.id - b.id).at(-1)!;
  expect(await delivery(last.eventId, "hook")).toMatchObject({ status: "skipped" });
});

test("B55 a page open in another tab, or brought back by the back button, follows a withdrawal made since", async ({
  page,
  context,
}) => {
  const said = async (id: string) =>
    ((await stored([id]))[0]?.body as { context?: { consent?: { purposes?: string[] } } })?.context?.consent?.purposes;
  await open(page, "/");
  await ol(page).consent(["analytics"]);
  const before = await ol(page).track("Signed Up");
  await expect.poll(() => said(before), { timeout: 10_000 }).toEqual(["necessary", "analytics"]);
  const other = await context.newPage();
  await open(other, "/next");
  await ol(other).consent(["analytics"]);
  const calls = ph.requests.length;
  await ol(other).consent([]);

  // No part of the first tab's page runs either.
  const after = await ol(page).track("Order Completed");
  await expect.poll(() => said(after), { timeout: 10_000 }).toEqual(["necessary"]);
  expect((await stored([after]))[0]).toMatchObject({ ephemeral: true });
  expect(await delivery(after, "hook")).toMatchObject({ status: "skipped" });
  await page.waitForTimeout(500);
  expect(ph.requests.length).toBe(calls);
  // Their yes counts again, though this page heard the same before.
  await ol(page).consent(["analytics"]);
  const again = await ol(page).track("Order Completed");
  await expect.poll(() => said(again), { timeout: 10_000 }).toEqual(["necessary", "analytics"]);
  await expect.poll(() => ph.requests.length, { timeout: 10_000 }).toBe(calls + 1);

  // Left by a link, and refused on the page after. What happens once it is back runs no part of it.
  await page.evaluate(() => addEventListener("storage", (e) => e.stopImmediatePropagation(), { capture: true }));
  await ol(other).consent(["analytics"]);
  await ol(other).consent([]);
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  const back = await ol(page).track("Order Completed");
  await expect.poll(() => said(back), { timeout: 10_000 }).toEqual(["necessary"]);
  expect(ph.requests.length).toBe(calls + 1);

  // A yes the collector never heard isn't gone by.
  await page.route("**/v1/consent", (r) => r.abort());
  await ol(page).consent(["analytics"]);
  const unheard = await ol(page).track("Signed Up");
  await expect.poll(() => said(unheard), { timeout: 10_000 }).toEqual(["necessary"]);
});

test("B51 a browser part does not run until its purposes are granted", async ({ page }) => {
  const before = ph.requests.length;
  await open(page, "/");
  await ol(page).consent(["marketing"]);
  await ol(page).track("Order Completed");
  await page.waitForTimeout(1500);
  expect(ph.requests.length).toBe(before);
  await ol(page).consent(["analytics"]);
  const id = await ol(page).track("Order Completed");
  await expect.poll(() => ph.requests.length, { timeout: 10_000 }).toBe(before + 1);
  expect((ph.requests.at(-1)!.body as { uuid: string }).uuid).toBe(id);
});

test("B52 events tracked before the CMP answers wait in page memory and leave as pending when the page closes", async ({
  page,
}) => {
  await open(page, "/");
  const id = await ol(page).track("Product Viewed");
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ol_q:")))).toEqual([]);
  await page.goto(`${site.origin}/next`);
  await expect.poll(async () => (await stored([id])).length, { timeout: 10_000 }).toBe(1);
  const [row] = await stored([id]);
  expect(row).toMatchObject({ ephemeral: true });
  expect((row!.body as { context: { consent: unknown } }).context.consent).toEqual({
    purposes: ["necessary"],
    signals: {},
    pending: true,
  });
  expect(await delivery(id, "hook")).toMatchObject({ status: "skipped" });
});

test.describe("with GPC", () => {
  test.use({ extraHTTPHeaders: { "sec-gpc": "1" } });
  test("B54 a browser sending Sec-GPC: 1 has the purposes in gpc.deny removed from its consent", async ({
    page,
    context,
  }) => {
    await open(page, "/");
    await ol(page).consent(["analytics", "marketing"]);
    const id = await ol(page).track("Signed Up");
    expect(decoded((await cookies(context))["ol_consent"]!.value).p).toEqual(["necessary", "analytics"]);
    await expect.poll(async () => (await stored([id])).length, { timeout: 10_000 }).toBe(1);
    expect(((await stored([id]))[0]!.body as { context: { consent: unknown } }).context.consent).toEqual({
      purposes: ["necessary", "analytics"],
      signals: { cmp: "api", answered: true, gpc: true, optedOut: ["marketing"] },
      at: expect.any(String),
    });
  });
});

// Tracks and waits until the collector has it, so a clock move comes after.
const sent = async (page: Page, e = "Signed Up") => {
  const id = await ol(page).track(e);
  await expect.poll(async () => (await stored([id])).length, { timeout: 10_000 }).toBe(1);
  return id;
};
const ctxOf = async (id: string) =>
  ((await stored([id]))[0]!.body as { context: { session?: { id: string }; clickIds?: Record<string, string> } })
    .context;

test("B6 an event more than 30 minutes after the last gets a new session, and within 30 minutes keeps it", async ({
  page,
}) => {
  await open(page, "/");
  await ol(page).consent(["analytics"]);
  const first = await sent(page);
  skew = 29 * 60_000;
  const near = await sent(page);
  skew = 29 * 60_000 + 31 * 60_000;
  const far = await sent(page);
  const [a, b, c] = [await ctxOf(first), await ctxOf(near), await ctxOf(far)];
  expect(a.session?.id).toBeTruthy();
  expect(b.session?.id).toBe(a.session?.id);
  expect(c.session?.id).toBeTruthy();
  expect(c.session?.id).not.toBe(a.session?.id);
});

test("B10 landing click ids reach every later event for 90 days when granted on the landing page", async ({ page }) => {
  await open(page, "/?gclid=G1&fbclid=F1&ScCid=S1&epik=P1");
  await ol(page).consent(["analytics", "marketing"]);
  const landing = await sent(page);
  await open(page, "/next");
  await ol(page).consent(["analytics", "marketing"]);
  const later = await sent(page);
  await page.evaluate(() => fetch("/api/order", { method: "POST" }));
  skew = 91 * 864e5;
  const expired = await sent(page);
  expect((await ctxOf(landing)).clickIds).toEqual({ gclid: "G1", fbclid: "F1", ScCid: "S1", epik: "P1" });
  expect((await ctxOf(later)).clickIds).toEqual({ gclid: "G1", fbclid: "F1", ScCid: "S1", epik: "P1" });
  expect((await ctxOf(expired)).clickIds).toBeUndefined();
  // The backend's event carries them too.
  const rows = await asSystem(site.t.db, (tx) => tx.select().from(events).where(eq(events.name, "Order Paid")));
  const order = rows.sort((a, b) => a.id - b.id).at(-1)!;
  expect((order.body as { context: { clickIds?: unknown } }).context.clickIds).toEqual({
    gclid: "G1",
    fbclid: "F1",
    ScCid: "S1",
    epik: "P1",
  });
});

test("B215 a page's utm_ parameters ride on its events as context.campaign, later pages of a granted visit keep them, and a denial forgets them", async ({
  page,
}) => {
  await open(page, "/?utm_source=facebook&utm_medium=paid&utm_campaign=spring&utm_id=7");
  await ol(page).consent(["analytics"]);
  expect(((await ctxOf(await sent(page))) as { campaign?: unknown }).campaign).toEqual({
    source: "facebook",
    medium: "paid",
    name: "spring",
  });
  // A later page of the visit carries the landing campaign.
  await open(page, "/next");
  await ol(page).consent(["analytics"]);
  expect(((await ctxOf(await sent(page))) as { campaign?: unknown }).campaign).toEqual({
    source: "facebook",
    medium: "paid",
    name: "spring",
  });
  // A denial forgets it, and a visit that never granted carries none.
  await ol(page).consent([]);
  await open(page, "/next");
  await ol(page).consent(["analytics"]);
  expect(((await ctxOf(await sent(page))) as { campaign?: unknown }).campaign).toBeUndefined();
});

test("B10 the configured param stands in for gclid, and click ids granted only on a later page are gone", async ({
  page,
}) => {
  await open(page, "/?gc=S1");
  await ol(page).consent(["analytics", "marketing"]);
  const fallback = await ol(page).track("Signed Up");
  await expect.poll(async () => (await stored([fallback])).length, { timeout: 10_000 }).toBe(1);
  expect((await ctxOf(fallback)).clickIds).toEqual({ gclid: "S1" });

  await page.context().clearCookies();
  await open(page, "/?gclid=G2");
  await ol(page).consent(["analytics"]);
  await open(page, "/next");
  await ol(page).consent(["analytics", "marketing"]);
  const later = await ol(page).track("Signed Up");
  await expect.poll(async () => (await stored([later])).length, { timeout: 10_000 }).toBe(1);
  expect((await ctxOf(later)).clickIds).toBeUndefined();
});

test("B358 what is done after someone signs out is someone new's, on this page and the next", async ({ page }) => {
  await open(page, "/?gclid=g-1&utm_source=google&utm_campaign=spring");
  await ol(page).consent(["analytics", "marketing"]);
  // In one go, as an app does it, so nothing waits for the new id.
  const [before, after] = await page.evaluate(() => {
    const o = (window as unknown as { olanva: Fw & { identify(id: string): string; reset(): Promise<void> } }).olanva;
    o.identify("u-1");
    const first = o.track("Before");
    void o.reset();
    return [first, o.track("After")];
  });
  await expect.poll(async () => (await stored([before!, after!])).length, { timeout: 10_000 }).toBe(2);
  await open(page, "/next");
  await ol(page).consent(["analytics", "marketing"]);
  const later = await ol(page).track("Later");
  await expect.poll(async () => (await stored([later])).length, { timeout: 10_000 }).toBe(1);

  const [b, a, l] = await Promise.all([before!, after!, later].map(async (id) => (await stored([id]))[0]!));
  const ctx = (e: typeof b) =>
    e!.body as { context: { clickIds?: unknown; campaign?: unknown; consent: { purposes: string[] } } };
  expect([b!.userId, a!.userId, l!.userId]).toEqual(["u-1", null, null]);
  expect(a!.anonymousId).toBeTruthy();
  expect(a!.anonymousId).not.toBe(b!.anonymousId);
  expect(l!.anonymousId).toBe(a!.anonymousId);
  // Their answer stands, and the ad that brought the one before brought nobody since.
  expect(ctx(a).context.consent.purposes).toEqual(ctx(b).context.consent.purposes);
  expect(ctx(b).context.clickIds).toEqual({ gclid: "g-1" });
  expect(ctx(l).context.clickIds).toBeUndefined();
  expect(ctx(l).context.campaign).toBeUndefined();
  expect(a!.profileId).not.toBe(b!.profileId);
});
