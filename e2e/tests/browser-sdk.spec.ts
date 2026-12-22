import { expect, test, type Page } from "@playwright/test";
import { asc, eq } from "drizzle-orm";
import { asSystem, ingestQueue, sources } from "@olanva/db";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;

test.beforeAll(async () => {
  site = await startSite();
  site.files.set("/", { type: "text/html", body: `<!doctype html><title>Home</title>${snippet(site.writeKey)}` });
  site.files.set("/next", { type: "text/html", body: "<!doctype html><title>Next</title>" });
});
test.afterAll(async () => {
  await site.close();
});

type Call = (...args: unknown[]) => string;
const loaded = (page: Page) => page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
const track = (page: Page, name: string) =>
  page.evaluate((n) => (window as unknown as { olanva: { track: Call } }).olanva.track(n), name);

async function queued(ids: string[]) {
  const rows = await asSystem(site.t.db, (tx) => tx.select().from(ingestQueue).orderBy(asc(ingestQueue.id)));
  return rows.filter((r) => ids.includes(r.eventId));
}

test("B8 the SDK loads from the own-origin path and sends only to that origin", async ({ page }) => {
  const hosts = new Set<string>();
  page.on("request", (req) => hosts.add(new URL(req.url()).origin));
  await page.goto(site.origin);
  await loaded(page);
  const id = await track(page, "B8 Clicked");
  await expect.poll(async () => (await queued([id])).length, { timeout: 10_000 }).toBe(1);
  expect([...hosts]).toEqual([site.origin]);
});

test("B9 offline events are sent in order with their times, and events tracked before pagehide arrive", async ({ page, context }) => {
  await page.goto(site.origin);
  await loaded(page);
  await context.setOffline(true);
  const ids = [await track(page, "B9 One"), await track(page, "B9 Two"), await track(page, "B9 Three")];
  await page.waitForTimeout(3000);
  const reconnect = new Date().toISOString();
  await context.setOffline(false);
  await expect.poll(async () => (await queued(ids)).length, { timeout: 20_000 }).toBe(3);
  const rows = await queued(ids);
  expect(rows.map((r) => r.eventId)).toEqual(ids);
  for (const r of rows) expect((r.body as { timestamp: string }).timestamp < reconnect).toBe(true);

  const last = await track(page, "B9 Leaving");
  await page.goto(`${site.origin}/next`);
  await expect.poll(async () => (await queued([last])).length, { timeout: 10_000 }).toBe(1);
});

test("B15 one invalid event is dropped and the rest of the queue is sent", async ({ page }) => {
  await page.goto(site.origin);
  await loaded(page);
  const ids = await page.evaluate(() => {
    const f = (window as unknown as { olanva: { track: Call; flush: () => Promise<void> } }).olanva;
    return [f.track("B15 Before"), f.track(""), f.track("B15 After")];
  });
  await expect.poll(async () => (await queued(ids)).map((r) => r.eventId), { timeout: 10_000 }).toEqual([ids[0], ids[2]]);
});

test("B170 an event is recorded as through the own-origin path only when the page posts to its own origin", async ({ page }) => {
  // The same collector reached as another site, as a page posting straight to it would.
  const other = site.origin.replace("127.0.0.1", "localhost");
  await asSystem(site.t.db, (tx) => tx.update(sources).set({ origins: [site.origin, other] }).where(eq(sources.id, site.sourceId)));
  await page.goto(site.origin);
  await loaded(page);
  const own = await track(page, "B170 Own");
  await page.goto(`${other}/next`);
  const direct = crypto.randomUUID();
  await page.evaluate(
    ([url, writeKey, id]) =>
      fetch(url!, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ writeKey, batch: [{ type: "track", event: "B170 Direct", messageId: id, anonymousId: "a" }] }) }).catch(() => undefined),
    [`${site.origin}/_e/v1/batch`, site.writeKey, direct],
  );
  await expect.poll(async () => (await queued([own, direct])).length, { timeout: 10_000 }).toBe(2);
  const rows = new Map((await queued([own, direct])).map((r) => [r.eventId, r.ownOrigin]));
  expect(rows.get(own)).toBe(true);
  expect(rows.get(direct)).toBe(false);
});

test("B315 someone from the shop opens one link, and their browser counts for nothing until they ask it back", async ({ page }) => {
  await page.goto(`${site.origin}/#ol-count=off`);
  await expect(page.getByRole("status")).toHaveText("Olanva won't count this browser on this site.");
  // The address is clean again, and the site's own calls do no harm.
  expect(page.url()).not.toContain("ol-count");
  await page.evaluate(() => (window as any).olanva.track?.("Own Click"));
  await page.goto(site.origin);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => Array.isArray((window as any).olanva))).toBe(true);
  // As a link opens it, in a page of its own.
  await page.goto("about:blank");
  await page.goto(`${site.origin}/#ol-count=on`);
  await loaded(page);
  const id = await track(page, "Counted Again");
  await expect.poll(async () => (await queued([id])).length, { timeout: 10_000 }).toBe(1);
  expect((await asSystem(site.t.db, (tx) => tx.select().from(ingestQueue))).some((r) => (r.body as any).event === "Own Click")).toBe(false);
});
