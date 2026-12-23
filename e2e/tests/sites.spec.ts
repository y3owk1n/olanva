import { expect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { catalogue } from "@olanva/destinations";
import { asSystem, events, profileClickIds, profiles, sources, visits } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { seedConfig } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { underNames } from "../fixtures/names.js";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

// B330: one business on several sites. All are the one server here, by other names of this machine:
// a shop and its landing pages on one domain, and a brand site on another.
let site: Site;
let shop: string;
let landing: string;
let brand: string;
test.beforeEach(async () => {
  site = await startSite();
  const at = (host: string) => site.origin.replace("127.0.0.1", host);
  [shop, landing, brand] = [at("shop.localhost"), at("lp.shop.localhost"), at("localhost")];
  await asSystem(site.t.db, (tx) =>
    tx
      .update(sources)
      .set({ origins: [shop, landing, brand] })
      .where(eq(sources.id, site.sourceId)),
  );
  await seedConfig(
    site.t.db,
    site.workspaceId,
    1,
    {
      v: 1,
      consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "api" } },
      identity: { purpose: "analytics", clickIds: { purpose: "marketing" } },
    },
    new Date(Date.now() - 1000),
  );
  const page = (title: string, more = "") => ({
    type: "text/html",
    body: `<!doctype html><title>${title}</title><a id="shop" href="${shop}/cart?size=2&fit=a+b#top">Shop</a> <a id="brand" href="${brand}/about">Brand</a> <a id="else" href="${site.origin}/else">Else</a>${snippet(site.writeKey)}${more}`,
  });
  for (const path of ["/", "/cart", "/about"]) site.files.set(path, page(path));
  site.files.set("/else", { type: "text/html", body: "<!doctype html><title>Else</title>" });
});
test.afterEach(async () => {
  await site.close();
});

type Ol = { consent(p: string[]): Promise<void>; track(e: string, p?: object): string; flush(): Promise<boolean> };
// Opens nothing, but answers the banner on the page that is open, and tracks one thing there.
async function did(page: Page, event: string, purposes = ["analytics", "marketing"]): Promise<string> {
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
  return page.evaluate(
    async ([e, p]) => {
      const ol = (window as unknown as { olanva: Ol }).olanva;
      await ol.consent(p);
      const id = ol.track(e, { order_id: e, value: 5, currency: "USD" });
      await ol.flush();
      return id;
    },
    [event, purposes] as const,
  );
}
async function routed(ids: string[]) {
  const versions = new VersionCache(site.t.db);
  await versions.refresh();
  await expect
    .poll(
      async () => {
        await routeBatch({ db: site.t.db, versions, catalogue, now: () => new Date() });
        return (await asSystem(site.t.db, (tx) => tx.select().from(events))).filter((r) => ids.includes(r.eventId))
          .length;
      },
      { timeout: 10_000 },
    )
    .toBe(ids.length);
  const rows = await asSystem(site.t.db, (tx) => tx.select().from(events));
  return ids.map((id) => rows.find((r) => r.eventId === id)!);
}

// How many people they are, with those joined since counted once.
async function people(rows: ({ profileId: string | null } | undefined)[]): Promise<number> {
  const all = new Map(
    (await asSystem(site.t.db, (tx) => tx.select().from(profiles))).map((p) => [p.id, p.mergedInto ?? p.id]),
  );
  return new Set(rows.map((r) => all.get(r!.profileId!))).size;
}

test("B330 a shop and its landing pages know a visitor as one, and an id from before they did is kept", async ({
  page,
  context,
}) => {
  // From when the shop was the only site: an id on its host alone.
  await asSystem(site.t.db, (tx) =>
    tx
      .update(sources)
      .set({ origins: [shop] })
      .where(eq(sources.id, site.sourceId)),
  );
  await page.goto(shop);
  const before = await did(page, "Before");
  await page.goto("about:blank");
  await routed([before]);
  await asSystem(site.t.db, (tx) =>
    tx
      .update(sources)
      .set({ origins: [shop, landing] })
      .where(eq(sources.id, site.sourceId)),
  );
  // Then they come to the landing page first, by an ad, where nothing is known of them yet.
  await page.goto(`${landing}/?utm_source=google&utm_medium=cpc&utm_campaign=sale&gclid=g1`);
  const ad = await did(page, "Landed");
  await page.goto(`${shop}/cart`);
  const bought = await did(page, "Order Completed");
  await page.goto(`${landing}/`);
  const again = await did(page, "Back");
  const [a, b, c, d] = await routed([before, ad, bought, again]);
  expect(await people([a, b, c, d])).toBe(1);
  expect(c!.anonymousId).toBe(b!.anonymousId);
  expect(d!.anonymousId).toBe(b!.anonymousId);
  expect(a!.anonymousId).not.toBe(b!.anonymousId);
  // The ad's click went along to where they bought.
  expect((c!.body as { context: { clickIds?: object } }).context.clickIds).toMatchObject({ gclid: "g1" });
  const ids = (await context.cookies()).filter((k) => k.name === "ol_id");
  expect(ids.map((k) => k.domain)).toEqual([".shop.localhost"]);
  const [first] = (await asSystem(site.t.db, (tx) => tx.select().from(visits))).filter((v) => v.campaign === "sale");
  expect(first).toMatchObject({ site: "lp.shop.localhost", exitSite: "lp.shop.localhost" });
});

test("B330 B229 a landing page that collects through a subdomain and a shop that forwards the path know a visitor as one", async ({
  browser,
}) => {
  const [shop, built, collect] = ["www.shop.example", "lp.shop.example", "collect.shop.example"];
  const collector = createIngest(site.t.db);
  const names = await underNames([shop, built, collect], (req, host) =>
    host === collect ? collector.fetch(req) : site.fetch(req),
  );
  const context = await browser.newContext({ proxy: names.proxy, ignoreHTTPSErrors: true });
  try {
    await asSystem(site.t.db, (tx) =>
      tx
        .update(sources)
        .set({ origins: [`https://${shop}`, `https://${built}`], collectHost: collect })
        .where(eq(sources.id, site.sourceId)),
    );
    site.files.set("/built", {
      type: "text/html",
      body: `<!doctype html><title>Built</title>${snippet(site.writeKey, `https://${collect}`)}`,
    });
    const page = await context.newPage();
    await page.goto(`https://${built}/built?utm_source=google&utm_medium=cpc&utm_campaign=sale&gclid=g3`);
    const ad = await did(page, "Landed");
    await page.goto(`https://${shop}/cart`);
    const bought = await did(page, "Order Completed");
    await page.goto(`https://${built}/built`);
    const again = await did(page, "Back");
    const [a, b, c] = await routed([ad, bought, again]);
    expect([b!.anonymousId, c!.anonymousId]).toEqual([a!.anonymousId, a!.anonymousId]);
    expect((b!.body as { context: { clickIds?: object } }).context.clickIds).toMatchObject({ gclid: "g3" });
    const ids = (await context.cookies()).filter((k) => k.name === "ol_id");
    expect(ids.map((k) => [k.domain, k.secure, k.httpOnly])).toEqual([[".shop.example", true, true]]);
  } finally {
    await context.close();
    await names.close();
  }
});

test("B330 a link to the business's other domain carries the visitor, and leaves no trace in either address", async ({
  page,
}) => {
  await page.goto(`${brand}/?gclid=g2`);
  const read = await did(page, "Read");
  const href = await page.locator("#shop").getAttribute("href");
  await page.locator("#shop").click();
  await page.waitForURL(`${shop}/cart?size=2&fit=a+b#top`);
  const bought = await did(page, "Order Completed");
  const [a, b] = await routed([read, bought]);
  expect(b!.anonymousId).toBe(a!.anonymousId);
  expect(b!.profileId).toBe(a!.profileId);
  expect((b!.body as { context: { clickIds?: object } }).context.clickIds).toMatchObject({ gclid: "g2" });
  await page.goBack();
  await expect(page.locator("#shop")).toHaveAttribute("href", href!);
});

test("B330 someone already known on both domains becomes one person, and only the collector can say so", async ({
  page,
}) => {
  await page.goto(shop);
  const first = await did(page, "Browsed");
  await page.goto(brand);
  const read = await did(page, "Read");
  await page.locator("#shop").click();
  await page.waitForURL(`${shop}/cart?size=2&fit=a+b#top`);
  const bought = await did(page, "Order Completed");
  const rows = await routed([first, read, bought]);
  expect(rows[2]!.anonymousId).toBe(rows[0]!.anonymousId);
  expect(rows[1]!.anonymousId).not.toBe(rows[0]!.anonymousId);
  expect(await people(rows)).toBe(1);

  // A page that says it itself is not believed.
  const r = await page.request.post(`${shop}/_e/v1/batch`, {
    headers: { origin: shop, "content-type": "text/plain" },
    data: JSON.stringify({
      writeKey: site.writeKey,
      batch: [
        {
          type: "track",
          event: "Said so",
          messageId: "said",
          anonymousId: "x-1",
          context: { sameAs: rows[0]!.anonymousId },
        },
      ],
    }),
  });
  expect(r.status()).toBe(200);
  const [said] = await routed(["said"]);
  expect((said!.body as { context?: { sameAs?: string } }).context?.sameAs).toBeUndefined();
});

test("B330 an id in a link from anywhere else, or with no consent, is not taken", async ({ page, browser }) => {
  await page.goto(brand);
  const read = await did(page, "Read");
  // The link as it is followed, for someone else to send on.
  const link = await page.evaluate(
    () =>
      new Promise<string>((done) => {
        const a = document.querySelector<HTMLAnchorElement>("#shop")!;
        a.addEventListener("click", (e) => (e.preventDefault(), done(a.href)));
        a.click();
      }),
  );
  expect(link).toContain("ol_from=");
  const other = await browser.newContext();
  const theirs = await other.newPage();
  await theirs.goto(link);
  await theirs.waitForURL(`${shop}/cart?size=2&fit=a+b#top`);
  const cart = await did(theirs, "Theirs");
  await other.close();
  const [a, b] = await routed([read, cart]);
  expect(b!.anonymousId).not.toBe(a!.anonymousId);
  expect(b!.profileId).not.toBe(a!.profileId);

  // Someone who said no takes nothing along, and a link out of the business is left alone.
  const no = await browser.newContext();
  const shy = await no.newPage();
  await shy.goto(brand);
  await did(shy, "Shy", []);
  const asked: string[] = [];
  shy.on("request", (q) => asked.push(q.url()));
  await shy.locator("#shop").click();
  await shy.waitForURL(`${shop}/cart?size=2&fit=a+b#top`);
  await shy.goto(brand);
  await did(shy, "Fine");
  await shy.locator("#else").click();
  await shy.waitForURL(`${site.origin}/else`);
  expect(asked.filter((u) => u.includes("ol_from"))).toEqual([]);
  await no.close();
  expect(await asSystem(site.t.db, (tx) => tx.select().from(profileClickIds))).toEqual([]);
});
