import { expect, test } from "@playwright/test";
import { deriveEventId } from "@fluxwren/ids";
import { seedSource } from "@fluxwren/testkit";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;

test.beforeAll(async () => {
  site = await startSite();
});
test.afterAll(async () => {
  await site.close();
});

test("B143 the same dedupKey in two workspaces gives two ids", async ({ page }) => {
  const other = await seedSource(site.t.db, "browser", [site.origin]);
  site.files.set("/a", { type: "text/html", body: `<!doctype html>${snippet(site.writeKey)}` });
  site.files.set("/b", { type: "text/html", body: `<!doctype html>${snippet(other.writeKey)}` });

  const idOn = async (path: string) => {
    await page.goto(site.origin + path);
    await page.waitForFunction(() => !Array.isArray((window as unknown as { fluxwren: unknown }).fluxwren));
    return page.evaluate(() =>
      (window as unknown as { fluxwren: { track: (...a: unknown[]) => string } }).fluxwren.track("Order Completed", { total: 10 }, { dedupKey: "ord-1" }),
    );
  };
  const a = await idOn("/a");
  const b = await idOn("/b");

  expect(a).not.toBe(b);
  expect(a).toBe(deriveEventId(site.workspaceId, "Order Completed", "ord-1"));
  expect(b).toBe(deriveEventId(other.workspaceId, "Order Completed", "ord-1"));
});
