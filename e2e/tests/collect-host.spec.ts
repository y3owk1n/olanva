import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { expect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { asSystem, events, sources } from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { createOlanva } from "@olanva/server";
import { seedConfig, seedSource } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

// B229: the site can't forward a path, so the collector is on a host of its own. Here that is
// another port of the same address, which browsers treat as the same site and another origin.
let site: Site;
let collector: ReturnType<typeof serve>;
let collect: string;

test.beforeAll(async () => {
  site = await startSite();
  collector = serve({ fetch: createIngest(site.t.db).fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((r) => collector.once("listening", r));
  collect = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
  await asSystem(site.t.db, (tx) =>
    tx
      .update(sources)
      .set({ collectHost: new URL(collect).host })
      .where(eq(sources.id, site.sourceId)),
  );
  const config = {
    v: 1,
    consent: { purposes: ["analytics"], adapter: { adapter: "api" } },
    identity: { purpose: "analytics" },
  };
  await seedConfig(site.t.db, site.workspaceId, 1, config, new Date(Date.now() - 1000));
  const api = await seedSource(site.t.db, "server", [], site.workspaceId, "api");
  const server = createOlanva({ endpoint: collect, writeKey: api.writeKey, secret: api.secret, flushInterval: 50 });
  // The site's own backend, reading the visitor's cookies (B20).
  site.backend.set("/api/order", async (req) => {
    server.fromRequest(req).track("Order Paid", { total: 42 });
    await server.flush();
    return new Response("ok");
  });
  for (const path of ["/", "/next"])
    site.files.set(path, {
      type: "text/html",
      body: `<!doctype html><title>Shop</title>${snippet(site.writeKey, collect)}`,
    });
});
test.afterAll(async () => {
  await new Promise((r) => collector.close(r));
  await site.close();
});

type Fw = { consent(p: string[]): Promise<void>; track(e: string): string };
const open = async (page: Page, path: string) => {
  await page.goto(`${site.origin}${path}`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
};
const track = (page: Page, e: string) => page.evaluate((e) => (window as unknown as { olanva: Fw }).olanva.track(e), e);
const stored = async () => {
  const versions = new VersionCache(site.t.db);
  await versions.refresh();
  await routeBatch({ db: site.t.db, versions, catalogue, now: () => new Date() });
  return asSystem(site.t.db, (tx) => tx.select().from(events));
};

test("B229 through a collect host the visitor stays one across pages, the site's server reads their cookies, and another site is refused", async ({
  page,
}) => {
  await open(page, "/");
  await page.evaluate(() => (window as unknown as { olanva: Fw }).olanva.consent(["analytics"]));
  const first = await track(page, "Order Completed");
  await open(page, "/next");
  await page.evaluate(() => (window as unknown as { olanva: Fw }).olanva.consent(["analytics"]));
  const second = await track(page, "Product Viewed");
  await page.evaluate(() => fetch("/api/order", { method: "POST" }));

  await expect
    .poll(
      async () => (await stored()).filter((r) => r.name === "Order Paid" || [first, second].includes(r.eventId)).length,
      { timeout: 10_000 },
    )
    .toBe(3);
  const rows = await stored();
  const id = rows.find((r) => r.eventId === first)!.anonymousId;
  expect(rows.map((r) => [r.name, r.anonymousId, r.ephemeral])).toEqual(
    expect.arrayContaining([
      ["Order Completed", id, false],
      ["Product Viewed", id, false],
      ["Order Paid", id, false],
    ]),
  );

  // Only the source's own sites get an answer they can read.
  const from = (origin: string) =>
    fetch(`${collect}/v1/batch`, {
      method: "POST",
      headers: { origin, "content-type": "text/plain" },
      body: JSON.stringify({
        writeKey: site.writeKey,
        batch: [{ type: "track", event: "Ping", messageId: crypto.randomUUID(), anonymousId: "a-1" }],
      }),
    });
  expect((await from(site.origin)).headers.get("access-control-allow-origin")).toBe(site.origin);
  const other = await from("https://elsewhere.example");
  expect(other.status).toBe(403);
  expect(other.headers.get("access-control-allow-origin")).toBeNull();
});
