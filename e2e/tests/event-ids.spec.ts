import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { asSystem, ingestQueue } from "@olanva/db";
import { createOlanva } from "@olanva/server";
import { deriveEventId } from "@olanva/ids";
import { seedSource } from "@olanva/testkit";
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
    await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
    return page.evaluate(() =>
      (window as unknown as { olanva: { track: (...a: unknown[]) => string } }).olanva.track(
        "Order Completed",
        { total: 10 },
        { dedupKey: "ord-1" },
      ),
    );
  };
  const a = await idOn("/a");
  const b = await idOn("/b");

  expect(a).not.toBe(b);
  expect(a).toBe(deriveEventId(site.workspaceId, "Order Completed", "ord-1"));
  expect(b).toBe(deriveEventId(other.workspaceId, "Order Completed", "ord-1"));
});

test("B22 the browser and server SDKs give the same id for the same event and dedupKey", async ({ page }) => {
  const backend = await seedSource(site.t.db, "server", [], site.workspaceId);
  site.files.set("/checkout", { type: "text/html", body: `<!doctype html>${snippet(site.writeKey)}` });
  await page.goto(`${site.origin}/checkout`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
  const fromBrowser = await page.evaluate(() =>
    (window as unknown as { olanva: { track: (...a: unknown[]) => string } }).olanva.track(
      "Order Completed",
      { total: 10 },
      { dedupKey: "ord-42" },
    ),
  );

  const ol = createOlanva({
    endpoint: `${site.origin}/_e`,
    writeKey: backend.writeKey,
    secret: backend.secret,
    workspaceId: site.workspaceId,
  });
  const fromServer = ol.track("Order Completed", { total: 10 }, { userId: "u1", dedupKey: "ord-42" });
  await ol.flush();

  expect(fromServer).toBe(fromBrowser);
  await expect
    .poll(
      async () => {
        const rows = await asSystem(site.t.db, (tx) =>
          tx.select().from(ingestQueue).where(eq(ingestQueue.eventId, fromBrowser)),
        );
        return rows.map((r) => r.sourceId).sort();
      },
      { timeout: 10_000 },
    )
    .toEqual([site.sourceId, backend.sourceId].sort());
});
