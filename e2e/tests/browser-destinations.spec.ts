import { expect, test, type Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { catalogue } from "@olanva/destinations";
import { asSystem, deliveries } from "@olanva/db";
import { fakeVendor, seedConfig, type FakeVendor } from "@olanva/testkit";
import { applyReceipts, routeBatch, VersionCache } from "@olanva/worker";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;
let up: FakeVendor;
let down: FakeVendor;

test.beforeAll(async () => {
  site = await startSite();
  up = await fakeVendor();
  down = await fakeVendor();
  down.respond(...Array.from({ length: 20 }, () => ({ status: 500 })));
  const host = (v: FakeVendor) => new URL(v.url).origin;
  const ph = (v: FakeVendor) => ({
    module: "posthog",
    settings: { host: host(v), apiKey: "phc_e2e" },
    events: { "Order Completed": { path: "browser" } },
  });
  await seedConfig(
    site.t.db,
    site.workspaceId,
    1,
    { v: 1, destinations: { ph: ph(up), down: ph(down) } },
    new Date(Date.now() - 1000),
  );
  site.files.set("/", { type: "text/html", body: `<!doctype html><title>Shop</title>${snippet(site.writeKey)}` });
});
test.afterAll(async () => {
  await up.close();
  await down.close();
  await site.close();
});

const loaded = (page: Page) =>
  page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));

test("B30 a browser part runs on the page and its receipt marks the browser delivery fired or failed", async ({
  page,
}) => {
  await page.goto(site.origin);
  await loaded(page);
  const id = await page.evaluate(() =>
    (window as unknown as { olanva: { track: (e: string, p: object) => string } }).olanva.track("Order Completed", {
      total: 42,
    }),
  );

  await expect.poll(() => up.requests.length, { timeout: 10_000 }).toBe(1);
  expect(up.requests[0]!.body).toMatchObject({
    api_key: "phc_e2e",
    event: "Order Completed",
    uuid: id,
    properties: { total: 42 },
  });

  const versions = new VersionCache(site.t.db);
  await versions.refresh();
  const deps = { db: site.t.db, versions, catalogue, now: () => new Date() };
  const statuses = async () => {
    await routeBatch(deps);
    await applyReceipts(site.t.db, new Date());
    const rows = await asSystem(site.t.db, (tx) =>
      tx
        .select()
        .from(deliveries)
        .where(and(eq(deliveries.eventId, id), eq(deliveries.path, "browser"))),
    );
    return Object.fromEntries(rows.map((r) => [r.destination, r.status]));
  };
  await expect.poll(statuses, { timeout: 15_000 }).toEqual({ ph: "fired", down: "failed" });
});

test("B332 a tool's own code on the page gets the address without the visitor's email", async ({ page }) => {
  await page.goto(`${site.origin}/?email=ada%40mail.example&utm_source=news`);
  await loaded(page);
  const before = up.requests.length;
  await page.evaluate(() =>
    (window as unknown as { olanva: { track: (e: string, p: object) => string } }).olanva.track("Order Completed", {
      total: 7,
      url: location.href,
    }),
  );
  await expect.poll(() => up.requests.length, { timeout: 10_000 }).toBeGreaterThan(before);
  const sent = JSON.stringify(up.requests.at(-1)!.body);
  expect(sent).toContain("email=hidden&utm_source=news");
  expect(sent).not.toContain("mail.example");
});

test("B262 with every other event sent from the page, one kept to the server or switched off isn't", async ({
  page,
}) => {
  const own = await fakeVendor();
  try {
    const ph = {
      module: "posthog",
      settings: { host: new URL(own.url).origin, apiKey: "phc_e2e" },
      events: { "*": { path: "browser" }, "Order Completed": { path: "server" }, "Signed Up": { off: true } },
    };
    await seedConfig(site.t.db, site.workspaceId, 2, { v: 1, destinations: { ph } }, new Date(Date.now() - 1000));
    await page.goto(site.origin);
    await loaded(page);
    await page.evaluate(() => {
      const f = (window as unknown as { olanva: { track: (e: string) => string } }).olanva;
      f.track("Order Completed");
      f.track("Signed Up");
      f.track("Last One");
    });
    const names = () => own.requests.map((r) => r.body.event);
    await expect.poll(names, { timeout: 10_000 }).toContain("Last One");
    // The page view goes too, sooner or later.
    expect(names().filter((n) => n !== "$pageview")).toEqual(["Last One"]);
  } finally {
    await own.close();
  }
});
