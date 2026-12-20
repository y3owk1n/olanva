import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { catalogue } from "@fluxwren/destinations";
import { asSystem, deliveries } from "@fluxwren/db";
import { fakeVendor, seedConfig, via, type FakeVendor } from "@fluxwren/testkit";
import { applyReceipts, deliverDue, routeBatch, VersionCache } from "@fluxwren/worker";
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
  const meta = { module: "meta", settings: { pixelId: "1234567890", accessToken: token }, purposes: ["necessary"], events: { "Order Completed": { path: "both" } } };
  await seedConfig(site.t.db, site.workspaceId, 1, { v: 1, destinations: { meta } }, new Date(Date.now() - 1000));
  site.files.set("/", { type: "text/html", body: `<!doctype html><title>Shop</title>${snippet(site.writeKey)}` });
});
test.afterAll(async () => {
  await vendor.close();
  await site.close();
});

const loaded = (page: Page) => page.waitForFunction(() => !Array.isArray((window as unknown as { fluxwren: unknown }).fluxwren));

test("B40 a both-path event goes through the pixel and the Conversions API under the same event id, and both deliveries are kept", async ({ page }) => {
  await page.route("https://connect.facebook.net/**", (r) => r.fulfill({ contentType: "application/javascript", body: FBEVENTS }));
  const served: Promise<string>[] = [];
  page.on("response", (r) => void served.push(r.text().catch(() => "")));
  await page.goto(site.origin);
  await loaded(page);
  const id = await page.evaluate(() => (window as unknown as { fluxwren: { track: (e: string, p: object) => string } }).fluxwren.track("Order Completed", { order_id: "o-1", revenue: 30, currency: "USD" }));

  const calls = () => page.evaluate(() => (window as unknown as { __fbq?: unknown[][] }).__fbq ?? []);
  await expect.poll(calls, { timeout: 10_000 }).toContainEqual(["trackSingle", "1234567890", "Purchase", { value: 30, currency: "USD", order_id: "o-1" }, { eventID: id }]);
  // The pixel's own automatic events are off, and the token never reaches the page.
  expect(await calls()).toContainEqual(["set", "autoConfig", false, "1234567890"]);
  const bodies = await Promise.all(served);
  expect(bodies.some((b) => b.includes("1234567890"))).toBe(true);
  expect(bodies.some((b) => b.includes(token))).toBe(false);

  const versions = new VersionCache(site.t.db);
  await versions.refresh();
  const deps = { db: site.t.db, versions, catalogue, now: () => new Date(), secretKey: randomBytes(32), fetch: via(vendor) };
  const statuses = async () => {
    await routeBatch(deps);
    await deliverDue(deps);
    await applyReceipts(site.t.db, new Date());
    const rows = await asSystem(site.t.db, (tx) => tx.select().from(deliveries).where(eq(deliveries.eventId, id)));
    return Object.fromEntries(rows.map((r) => [r.path, r.status]));
  };
  await expect.poll(statuses, { timeout: 15_000 }).toEqual({ browser: "fired", server: "sent" });
  expect(vendor.requests[0]!.body.data[0]).toMatchObject({ event_name: "Purchase", event_id: id });
});
