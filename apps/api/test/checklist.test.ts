import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { deriveEventId } from "@olanva/ids";
import { createIngest } from "@olanva/ingest";
import { catalogue } from "@olanva/destinations";
import { fakeVendor, seedSource, via, type FakeVendor } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { harness, hookConfig } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
let clock = new Date();
beforeAll(async () => {
  vendor = await fakeVendor();
  h = await harness(() => clock, via(vendor));
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

// The draft with a webhook, a Meta destination and a consent item.
const config = (meta: unknown) => ({
  ...hookConfig(),
  consent: { adapter: { adapter: "api" } },
  destinations: { ...hookConfig().destinations, meta },
});

async function shop() {
  const w = await h.workspace({ mia: { role: "marketer" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const api = await seedSource(h.t.db, "server", [], w.ws, "api");
  const ingest = createIngest(h.t.db);
  // Through the site's own /_e/ path, as the browser reports it.
  const fromWeb = (batch: unknown[], site = "same-origin", cookie = "") =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example", "sec-fetch-site": site, cookie },
      body: JSON.stringify({ writeKey: web.writeKey, batch }),
    });
  // A consent answer, returning the cookies it set and the id to use.
  const answer = async (purposes: string[]) => {
    const r = await ingest.request("/v1/consent", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: web.writeKey, purposes, signals: { cmp: "onetrust" } }),
    });
    const cookie = r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return { cookie, id: ((await r.json()) as { anonymousId: string }).anonymousId };
  };
  const fromApi = (batch: unknown[]) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
      body: JSON.stringify({ batch }),
    });
  // The worker routes queued events into the events table the checklist reads.
  const list = async () => {
    const versions = new VersionCache(h.t.db);
    await versions.refresh();
    await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date() });
    return (await w.users.mia!.get(`${w.path}/checklist`)).body;
  };
  return { ...w, web, api, fromWeb, fromApi, answer, list };
}

test("B170 checklist items tick themselves from traffic and publishing", async () => {
  const s = await shop();
  let l = await s.list();
  expect(l.complete).toBe(false);
  expect(l.items.map((i: any) => [i.id, i.done])).toEqual([
    ["page", false],
    ["identity", false],
    ["consent", false],
    ["server", false],
    ["linked", false],
    ["standard", false],
    ["pair", false],
    ["published", false],
  ]);

  // A page posting straight to the collector, not through its own origin, does not count.
  await s.fromWeb([{ type: "page", messageId: "p0", anonymousId: "a1" }], "cross-site");
  expect((await s.list()).items.find((i: any) => i.id === "page").done).toBe(false);
  await s.fromWeb([{ type: "page", messageId: "p1", anonymousId: "a1" }]);
  // A server event without request context does not count. A name of its own is not standard.
  await s.fromApi([{ type: "track", event: "signup", messageId: "s0", userId: "u1" }]);
  l = await s.list();
  expect(l.items.map((i: any) => [i.id, i.done])).toEqual([
    ["page", true],
    ["identity", false],
    ["consent", false],
    ["server", false],
    ["linked", false],
    ["standard", false],
    ["pair", false],
    ["published", false],
  ]);

  // A consent answer from the banner, then an event under the id it set.
  const { cookie, id } = await s.answer(["analytics"]);
  const consent = { purposes: ["analytics"], signals: { cmp: "onetrust" } };
  await s.fromWeb([{ type: "page", messageId: "p2", anonymousId: id, context: { consent } }], "same-origin", cookie);
  // An identify from the page with an email links the visitor.
  await s.fromWeb(
    [
      {
        type: "identify",
        messageId: "i1",
        anonymousId: id,
        traits: { email: "Ann@Shop.example" },
        context: { consent },
      },
    ],
    "same-origin",
    cookie,
  );

  const ctx = { ip: "203.0.113.9", userAgent: "Mozilla/5.0" };
  await s.fromWeb([{ type: "track", event: "Order Completed", messageId: "order-1", anonymousId: "a1" }]);
  await s.fromApi([{ type: "track", event: "Order Completed", messageId: "order-1", userId: "u1", context: ctx }]);
  l = await s.list();
  expect(l.items.find((i: any) => i.id === "standard").done).toBe(true);
  // Meta in the draft lists the tested item. A test Meta refuses does not tick it, one it takes does.
  await s.users.mia!.put(`${s.path}/connections/meta-main`, {
    module: "meta",
    secrets: { accessToken: "EAAB".padEnd(30, "x") },
  });
  await s.users.mia!.put(`${s.path}/draft`, {
    config: config({
      module: "meta",
      settings: { pixelId: "1234567890" },
      connection: "meta-main",
      purposes: ["necessary"],
    }),
  });
  const tested = async () => (await s.list()).items.find((i: any) => i.id === "tested").done;
  expect(await tested()).toBe(false);
  // A webhook's test goes to its own live URL, so it does not tick it.
  vendor.respond({ status: 200 });
  expect((await s.users.mia!.post(`${s.path}/destinations/hook/test`, {})).body.ok).toBe(true);
  expect(await tested()).toBe(false);
  const send = async () => (await s.users.mia!.post(`${s.path}/destinations/meta/test`, { code: "TEST1" })).body.ok;
  vendor.respond({ status: 400, body: { error: { message: "bad", code: 100 } } });
  expect(await send()).toBe(false);
  expect(await tested()).toBe(false);
  vendor.respond({ status: 200, body: { events_received: 1 } });
  expect(await send()).toBe(true);
  await s.users.mia!.post(`${s.path}/publish`);
  l = await s.list();
  expect(l.items.every((i: any) => i.done && i.ok)).toBe(true);
  expect(l.complete).toBe(true);
  expect(l.items.find((i: any) => i.id === "pair").title).toBe(
    "Each Order Completed counts once, even when sent twice",
  );
});

test("B174 once complete, an item that stops being true is a warning and the checklist stays complete", async () => {
  const s = await shop();
  const { cookie, id } = await s.answer(["analytics"]);
  const context = { consent: { purposes: ["analytics"], signals: { cmp: "onetrust" } } };
  await s.fromWeb(
    [
      { type: "page", messageId: "p1", anonymousId: id, context },
      { type: "identify", messageId: "i1", anonymousId: id, traits: { email: "ann@shop.example" }, context },
      { type: "track", event: "Order Completed", messageId: "o1", anonymousId: id, context },
    ],
    "same-origin",
    cookie,
  );
  await s.fromApi([
    {
      type: "track",
      event: "Order Completed",
      messageId: "o1",
      userId: "u1",
      context: { ip: "203.0.113.9", userAgent: "UA" },
    },
  ]);
  // A webhook has no vendor test mode, so setup completes without a test.
  await s.users.mia!.put(`${s.path}/draft`, { config: { ...hookConfig(), consent: { adapter: { adapter: "api" } } } });
  await s.users.mia!.post(`${s.path}/publish`);
  expect((await s.list()).items.map((i: any) => i.id)).not.toContain("tested");
  // Meta added after setup completed lists the tested item as a warning, and setup stays complete.
  await s.users.mia!.put(`${s.path}/connections/meta-main`, {
    module: "meta",
    secrets: { accessToken: "EAAB".padEnd(30, "x") },
  });
  await s.users.mia!.put(`${s.path}/draft`, {
    config: config({ module: "meta", settings: { pixelId: "1234567890" }, connection: "meta-main" }),
  });
  const later = await s.list();
  expect(later.complete).toBe(true);
  expect(later.items.find((i: any) => i.id === "tested")).toMatchObject({
    done: false,
    ok: false,
    warning: expect.stringContaining("No tool has taken a test yet"),
  });
  expect((await s.list()).complete).toBe(true);

  clock = new Date(Date.now() + 2 * 3_600_000);
  const l = await s.list();
  clock = new Date();
  expect(l.complete).toBe(true);
  const page = l.items.find((i: any) => i.id === "page");
  expect(page).toMatchObject({ done: true, ok: false, warning: "No page events in the last hour." });
  expect(l.items.find((i: any) => i.id === "published")).toMatchObject({ done: true, ok: true });
});

test("B171 an unticked item names what is missing, and the install link fills in the detected platform", async () => {
  const site = createServer((_, res) => {
    res.writeHead(200, { "x-powered-by": "Next.js" });
    res.end();
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const w = await h.workspace({ mia: { role: "marketer" } });
  await seedSource(h.t.db, "browser", [origin], w.ws, "web");

  const l = (await w.users.mia!.get(`${w.path}/checklist`)).body;
  expect(l.items.find((i: any) => i.id === "server").missing).toMatch(/userAgent/);
  const link = await w.users.mia!.post(`${w.path}/install-links`, {});
  expect(link.status).toBe(201);
  expect(link.body.platform).toBe("nextjs");
  const page = await (await h.app.request(new URL(link.body.url).pathname)).text();
  expect(page).toContain("next.config.ts");
  expect(page).not.toContain("nginx.conf");
  site.close();
});

test("B286 the request the install page prints works as it is, and with its page's copy counts one order", async () => {
  const s = await shop();
  const { body } = await s.users.mia!.post(`${s.path}/install-links`, { platform: "nginx" });
  const html = (await (await h.app.request(new URL(body.url).pathname)).text())
    .replace(/&#34;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
  expect(html).not.toContain("@olanva/server");
  const curl = /curl \S+\/v1\/batch[\s\S]*?-d '([\s\S]*?)'<\/pre>/.exec(html)!;
  expect(curl[0]).toContain(`-u "${s.api.writeKey}:$OLANVA_SECRET"`);
  const { batch } = JSON.parse(curl[1]!);
  expect((await s.fromApi(batch)).status).toBe(200);
  let l = await s.list();
  const done = (id: string) => l.items.find((i: any) => i.id === id).done;
  expect([done("server"), done("pair")]).toEqual([true, false]);
  // The page's copy, with the id the browser SDK derives from the same dedupKey (B22).
  await s.fromWeb([
    {
      type: "track",
      event: "Order Completed",
      messageId: deriveEventId(s.ws, "Order Completed", "1001"),
      anonymousId: "a1",
    },
  ]);
  l = await s.list();
  expect(done("pair")).toBe(true);
  expect((await s.fromApi([{ ...batch[0], dedupKey: "" }])).status).toBe(400);
});

test("B172 the install page works without an account, shows no secrets, and expires after 7 days", async () => {
  const s = await shop();
  const keyOnly = await s.users.owner!.post(`${s.path}/sources`, {
    name: "internal",
    type: "server",
    auth: "writeKey",
  });
  const { body } = await s.users.mia!.post(`${s.path}/install-links`, { platform: "nginx" });
  const path = new URL(body.url).pathname;

  const res = await h.app.request(path);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).toContain(s.web.writeKey);
  expect(html).toContain(s.api.writeKey);
  expect(html).toContain("/_e/v1/sdk.js?k=");
  expect(html).not.toContain(s.api.secret!);
  expect(html).not.toContain(keyOnly.body.source.writeKey);
  expect(html).not.toMatch(/sk_[A-Za-z0-9]/);

  clock = new Date(Date.now() + 7 * 86_400_000 + 60_000);
  const late = await h.app.request(path);
  clock = new Date();
  expect(late.status).toBe(410);
  expect((await h.app.request("/install/not-a-real-token")).status).toBe(404);
});
