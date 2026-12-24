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
const loaded = (page: Page) =>
  page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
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

test("B9 offline events are sent in order with their times, and events tracked before pagehide arrive", async ({
  page,
  context,
}) => {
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
  await expect
    .poll(async () => (await queued(ids)).map((r) => r.eventId), { timeout: 10_000 })
    .toEqual([ids[0], ids[2]]);
});

test("B396 events in any script that piled up while offline all arrive", async ({ page, context }) => {
  await page.goto(site.origin);
  await loaded(page);
  await context.setOffline(true);
  const ids = await page.evaluate(() => {
    const f = (window as unknown as { olanva: { track: Call } }).olanva;
    return Array.from({ length: 90 }, () => f.track("B396 Viewed", { names: "\u8dd1\u978b".repeat(1200) }));
  });
  await context.setOffline(false);
  await expect.poll(async () => (await queued(ids)).length, { timeout: 20_000 }).toBe(90);
});

test("B399 the tag leaves room in the site's own storage when the collector is never reached, and keeps the newest", async ({
  page,
}) => {
  await page.route("**/v1/batch", (r) => r.abort());
  await page.goto(site.origin);
  await loaded(page);
  const fill = () =>
    page.evaluate(() => {
      const f = (window as unknown as { olanva: { track: Call } }).olanva;
      return Array.from({ length: 300 }, () => f.track("B399 Viewed", { text: "x".repeat(1500) }));
    });
  const used = () =>
    page.evaluate(() => Object.entries(localStorage).reduce((n, [k, v]) => n + k.length + String(v).length, 0));
  await fill();
  await expect.poll(used).toBeGreaterThan(400_000);
  // The next page takes over what this one left.
  await page.goto(site.origin);
  await loaded(page);
  const ids = await fill();
  await expect.poll(used).toBeGreaterThan(400_000);
  expect(await used()).toBeLessThan(510_000);
  await page.unroute("**/v1/batch");
  await page.goto(`${site.origin}/?back`);
  await expect.poll(async () => (await queued(ids.slice(-100))).length, { timeout: 20_000 }).toBe(100);
});

test("B170 an event is recorded as through the own-origin path only when the page posts to its own origin", async ({
  page,
}) => {
  // The same collector reached as another site, as a page posting straight to it would.
  const other = site.origin.replace("127.0.0.1", "localhost");
  await asSystem(site.t.db, (tx) =>
    tx
      .update(sources)
      .set({ origins: [site.origin, other] })
      .where(eq(sources.id, site.sourceId)),
  );
  await page.goto(site.origin);
  await loaded(page);
  const own = await track(page, "B170 Own");
  await page.goto(`${other}/next`);
  const direct = crypto.randomUUID();
  await page.evaluate(
    ([url, writeKey, id]) =>
      fetch(url!, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({
          writeKey,
          batch: [{ type: "track", event: "B170 Direct", messageId: id, anonymousId: "a" }],
        }),
      }).catch(() => undefined),
    [`${site.origin}/_e/v1/batch`, site.writeKey, direct],
  );
  await expect.poll(async () => (await queued([own, direct])).length, { timeout: 10_000 }).toBe(2);
  const rows = new Map((await queued([own, direct])).map((r) => [r.eventId, r.ownOrigin]));
  expect(rows.get(own)).toBe(true);
  expect(rows.get(direct)).toBe(false);
});

test("B315 someone from the shop opens one link, and their browser counts for nothing until they ask it back", async ({
  page,
}) => {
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
  expect(
    (await asSystem(site.t.db, (tx) => tx.select().from(ingestQueue))).some(
      (r) => (r.body as any).event === "Own Click",
    ),
  ).toBe(false);
});

type Seen = { name?: string; path: string; title: string };
// Page views a site got, in the order they happened.
async function views(at: Site): Promise<Seen[]> {
  const rows = await asSystem(at.t.db, (tx) => tx.select().from(ingestQueue));
  return rows
    .map(
      (r) =>
        r.body as {
          type: string;
          name?: string;
          timestamp: string;
          context: { page: { path: string } };
          properties: { title: string };
        },
    )
    .filter((b) => b.type === "page")
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .map((b) => ({ ...(b.name && { name: b.name }), path: b.context.page.path, title: b.properties.title }));
}

test.describe("B328 pages", () => {
  let site: Site;
  const html = (path: string, body: string) =>
    site.files.set(path, { type: "text/html", body: `<!doctype html>${body}` });
  test.beforeEach(async () => {
    site = await startSite();
    html("/", `<title>Home</title>${snippet(site.writeKey)}`);
    html("/next", "<title>Next</title>");
  });
  test.afterEach(async () => {
    await site.close();
  });

  test("B328 the tag alone counts each page, in an app that never reloads too", async ({ page }) => {
    await page.goto(site.origin);
    await loaded(page);
    await expect.poll(() => views(site), { timeout: 10_000 }).toEqual([{ path: "/", title: "Home" }]);
    await page.evaluate(() => {
      history.pushState({}, "", "/mugs");
      document.title = "Mugs";
    });
    await expect.poll(() => views(site), { timeout: 10_000 }).toHaveLength(2);
    // Sorting a list and jumping down the page are the same page.
    await page.evaluate(() => {
      history.replaceState({}, "", "/mugs?sort=price");
      history.pushState({}, "", "/mugs?sort=price#reviews");
    });
    await page.goBack();
    await page.goBack();
    await expect.poll(() => views(site), { timeout: 10_000 }).toHaveLength(3);
    // Gone before it settled, and still counted.
    await page.evaluate(() => {
      history.pushState({}, "", "/cups");
      document.title = "Cups";
    });
    await page.goto(`${site.origin}/next`);
    await expect
      .poll(async () => (await views(site)).map((v) => v.path), { timeout: 10_000 })
      .toEqual(["/", "/mugs", "/", "/cups"]);
    expect((await views(site))[1]).toEqual({ path: "/mugs", title: "Mugs" });
  });

  test("B328 a page the back button brings back as it was left counts again, by the name the site gave it", async ({
    page,
  }) => {
    html("/own", `<title>Own</title>${snippet(site.writeKey)}<script>olanva.page("Mine")</script>`);
    for (const [path, seen] of [
      ["/", { path: "/", title: "Home" }],
      ["/own", { name: "Mine", path: "/own", title: "Own" }],
    ] as const) {
      const before = (await views(site)).length;
      await page.goto(site.origin + path);
      await loaded(page);
      await expect.poll(async () => (await views(site)).slice(before), { timeout: 10_000 }).toEqual([seen]);
      await page.evaluate(() => {
        dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      await expect.poll(async () => (await views(site)).slice(before), { timeout: 10_000 }).toEqual([seen, seen]);
    }
  });

  test("B328 a site that counts a page itself isn't counted twice, and can turn it off", async ({ page }) => {
    html("/own", `<title>Own</title>${snippet(site.writeKey)}<script>olanva.page("Mine")</script>`);
    html(
      "/off",
      `<title>Off</title>${snippet(site.writeKey).replace("<script async", '<script async data-pages="off"')}`,
    );
    await page.goto(`${site.origin}/own`);
    await loaded(page);
    await page.evaluate(() => {
      history.pushState({}, "", "/own/two");
      (window as unknown as { olanva: { page: Call } }).olanva.page("Two");
    });
    await page.waitForTimeout(500);
    await page.goto(`${site.origin}/off`);
    await loaded(page);
    await page.waitForTimeout(500);
    const last = await track(page, "B328 Off");
    await expect
      .poll(
        async () => (await asSystem(site.t.db, (tx) => tx.select().from(ingestQueue))).some((r) => r.eventId === last),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect((await views(site)).map((v) => v.name)).toEqual(["Mine", "Two"]);
  });

  test("B328 a page the browser loads ahead counts only once it is opened", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(document, "prerendering", {
        configurable: true,
        get: () => !(window as unknown as { opened?: boolean }).opened,
      });
    });
    await page.goto(site.origin);
    await page.evaluate(() => (window as unknown as { olanva: { track: Call } }).olanva.track("B328 Early"));
    await page.waitForTimeout(3000);
    expect(await asSystem(site.t.db, (tx) => tx.select().from(ingestQueue))).toEqual([]);
    await page.evaluate(() => {
      (window as unknown as { opened: boolean }).opened = true;
      document.dispatchEvent(new Event("prerenderingchange"));
    });
    await expect.poll(() => views(site), { timeout: 10_000 }).toEqual([{ path: "/", title: "Home" }]);
  });
});
