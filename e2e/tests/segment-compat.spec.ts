import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { bundle } from "../fixtures/bundle.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;

test.beforeAll(async () => {
  site = await startSite();
  site.files.set("/ajs.js", {
    type: "text/javascript",
    body: await bundle(fileURLToPath(new URL("../fixtures/ajs-entry.ts", import.meta.url))),
  });
  site.files.set("/", {
    type: "text/html",
    body: `<!doctype html><script>window.ol = { writeKey: ${JSON.stringify(site.writeKey)} }</script><script src="/ajs.js"></script>`,
  });
});
test.afterAll(async () => {
  await site.close();
});

test("B2 an analytics.js client sends events that arrive unchanged in the raw log", async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/_e/v1/")) sent.push(req.postDataJSON() as Record<string, unknown>);
  });
  await page.goto(site.origin);
  await page.evaluate(async () => {
    type Call = (...args: unknown[]) => Promise<unknown>;
    const a = (window as unknown as { analytics: { track: Call; identify: Call; page: Call } }).analytics;
    await a.identify("u1", { email: "a@example.com", plan: "pro" });
    await a.track("Order Completed", { total: 10, currency: "USD" });
    await a.page("Docs", "Install");
  });
  await expect.poll(() => sent.length).toBe(3);

  await expect.poll(async () => (await site.rawLog()).length, { timeout: 10_000 }).toBe(3);
  const raw = await site.rawLog();
  const byId = new Map(raw.map((e) => [e["messageId"], e]));
  // The collector adds the visitor's IP. analytics.js sends its own user agent, which is kept.
  for (const body of sent)
    expect(byId.get(body["messageId"])).toEqual({
      ...body,
      context: { ...(body["context"] as object), ip: "127.0.0.1" },
    });
});
