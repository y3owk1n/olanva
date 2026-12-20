import { randomBytes } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { catalogue } from "@fluxwren/destinations";
import { asSystem, deliveries, events } from "@fluxwren/db";
import { createFluxwren } from "@fluxwren/server";
import { fakeVendor, seedConfig, seedSource, type FakeVendor } from "@fluxwren/testkit";
import { deliverDue, routeBatch, VersionCache } from "@fluxwren/worker";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;
let hook: FakeVendor;
let ph: FakeVendor;
let server: ReturnType<typeof createFluxwren>;

test.beforeAll(async () => {
  site = await startSite();
  hook = await fakeVendor();
  ph = await fakeVendor();
  const config = {
    v: 1,
    consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "api" } },
    destinations: {
      hook: { module: "webhook", settings: { url: hook.url }, purposes: ["analytics"] },
      ph: { module: "posthog", settings: { host: new URL(ph.url).origin, apiKey: "phc_e2e" }, purposes: ["analytics"], events: { "Order Completed": { path: "browser" } } },
    },
  };
  await seedConfig(site.t.db, site.workspaceId, 1, config, new Date(Date.now() - 1000));
  const api = await seedSource(site.t.db, "server", [], site.workspaceId, "api");
  server = createFluxwren({ endpoint: `${site.origin}/_e`, writeKey: api.writeKey, secret: api.secret, flushInterval: 50 });
  // The site's backend tracks with the browser's identity (B20).
  site.backend.set("/api/order", async (req) => {
    server.fromRequest(req).track("Order Paid", { total: 42 });
    await server.flush();
    return new Response("ok");
  });
  for (const path of ["/", "/next"]) site.files.set(path, { type: "text/html", body: `<!doctype html><title>Shop</title>${snippet(site.writeKey)}` });
});
test.afterAll(async () => {
  await hook.close();
  await ph.close();
  await site.close();
});

type Fw = { consent(p: string[]): Promise<void>; track(e: string, p?: object): string };
const fw = (page: Page) => ({
  consent: (p: string[]) => page.evaluate((p) => (window as unknown as { fluxwren: Fw }).fluxwren.consent(p), p),
  track: (e: string) => page.evaluate((e) => (window as unknown as { fluxwren: Fw }).fluxwren.track(e), e),
});
const open = async (page: Page, path: string) => {
  await page.goto(`${site.origin}${path}`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { fluxwren: unknown }).fluxwren));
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
const cookies = async (context: BrowserContext) => Object.fromEntries((await context.cookies()).map((c) => [c.name, c]));

test("B5 a granted identity purpose sets fw_id, the next page and the backend use its id, and the destinations that need it get the events", async ({ page, context }) => {
  const answers: string[] = [];
  page.on("response", (r) => r.url().endsWith("/v1/consent") && answers.push(r.headers()["cache-control"] ?? ""));
  await open(page, "/");
  await fw(page).consent(["analytics"]);
  const first = await fw(page).track("Order Completed");
  const c = await cookies(context);
  expect(c["fw_id"]).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(c["fw_id"]!.expires - Date.now() / 1000).toBeGreaterThan(399 * 24 * 3600);
  expect(c["fw_consent"]).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax" });
  expect(answers).toEqual(["private, no-store"]);

  await open(page, "/next");
  await fw(page).consent(["analytics"]);
  const second = await fw(page).track("Product Viewed");
  await page.evaluate(() => fetch("/api/order", { method: "POST" }));
  await expect.poll(async () => (await stored([first, second])).length, { timeout: 10_000 }).toBe(2);
  const rows = await asSystem(site.t.db, (tx) => tx.select().from(events));
  const id = rows.find((r) => r.eventId === first)!.anonymousId;
  expect(rows.map((r) => [r.name ?? r.type, r.anonymousId, r.ephemeral])).toEqual(
    expect.arrayContaining([["Order Completed", id, false], ["Product Viewed", id, false], ["Order Paid", id, false]]),
  );

  await expect.poll(() => ph.requests.length, { timeout: 10_000 }).toBe(1);
  expect((ph.requests[0]!.body as { distinct_id: string }).distinct_id).toBe(id);
  await route();
  const sent = hook.requests.flatMap((r) => (r.body as { batch: { event?: string; anonymousId: string }[] }).batch);
  expect(sent.map((e) => [e.event ?? "page", e.anonymousId])).toEqual(expect.arrayContaining([["Order Completed", id], ["Order Paid", id]]));
});

test("B5 a denial sets no fw_id, events carry an ephemeral id, and a destination that needs the purpose skips them", async ({ page, context }) => {
  await open(page, "/");
  await fw(page).consent([]);
  const id = await fw(page).track("Signed Up");
  expect((await cookies(context))["fw_id"]).toBeUndefined();
  await expect.poll(async () => (await stored([id])).length, { timeout: 10_000 }).toBe(1);
  expect((await stored([id]))[0]).toMatchObject({ ephemeral: true });
  await route();
  const [d] = await asSystem(site.t.db, (tx) => tx.select().from(deliveries).where(and(eq(deliveries.eventId, id), eq(deliveries.destination, "hook"))));
  expect(d).toMatchObject({ status: "skipped", skipReason: "consent not granted for analytics" });
});
