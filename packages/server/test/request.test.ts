import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { encodeOlConsent, encodeOlId } from "@olanva/cookies";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createOlanva } from "../src/index.js";
import { startCollector } from "./collector.js";

let c: Awaited<ReturnType<typeof startCollector>>;

beforeAll(async () => {
  c = await startCollector();
});
afterAll(async () => {
  await c.close();
});

const client = (ip?: Parameters<typeof createOlanva>[0]["ip"]) =>
  createOlanva({
    endpoint: c.endpoint,
    writeKey: c.writeKey,
    secret: c.secret,
    workspaceId: c.workspaceId,
    ...(ip ? { ip } : {}),
  });

test("B20 an event from fromRequest carries the browser's ids, session, consent, click ids and cookies", async () => {
  const ol = client();
  const olId = encodeOlId({
    a: "anon-1",
    s: { id: "sess-1", st: Date.UTC(2026, 11, 20, 9), at: Date.UTC(2026, 11, 20, 9, 5) },
    c: { gclid: { v: "Cj0K", t: Date.now() } },
  });
  const olConsent = encodeOlConsent({ p: ["analytics", "marketing"], t: 1, cv: "v3" });
  const req = new Request("https://shop.example/checkout", {
    headers: {
      cookie: `ol_id=${olId}; ol_consent=${olConsent}; _fbp=fb.1.1.2; _ga=GA1.1.3.4; _ga_ABC=GS1.1.5; theme=dark`,
      "user-agent": "Mozilla/5.0 Test",
    },
  });
  const id = ol.fromRequest(req).track("Order Completed", { total: 10 });
  await ol.flush();

  const [e] = (await c.queued()).filter((q) => q["messageId"] === id);
  expect(e).toMatchObject({
    type: "track",
    event: "Order Completed",
    anonymousId: "anon-1",
    context: {
      session: { id: "sess-1", startedAt: "2026-12-20T09:00:00.000Z" },
      consent: { purposes: ["analytics", "marketing"] },
      clickIds: { gclid: "Cj0K" },
      cookies: { _fbp: "fb.1.1.2", _ga: "GA1.1.3.4", _ga_ABC: "GS1.1.5" },
      userAgent: "Mozilla/5.0 Test",
    },
  });
  expect(e!["context"]["cookies"]).not.toHaveProperty("theme");
});

test("B204 a fromRequest event carries the cookie's purposes and GPC, and B10 drops click ids older than 90 days", async () => {
  const ol = client();
  const old = Date.now() - 91 * 86_400_000;
  const olId = encodeOlId({ a: "anon-2", c: { gclid: { v: "old", t: old }, fbclid: { v: "new", t: Date.now() } } });
  const olConsent = encodeOlConsent({ p: ["necessary", "analytics"], t: 1, cv: "1" });
  const req = new Request("https://shop.example/checkout", {
    headers: { cookie: `ol_id=${olId}; ol_consent=${olConsent}`, "sec-gpc": "1" },
  });
  const id = ol.fromRequest(req).track("Order Paid");
  await ol.flush();
  const [e] = (await c.queued()).filter((q) => q["messageId"] === id);
  expect(e!["context"]["consent"]).toEqual({ purposes: ["necessary", "analytics"], signals: { gpc: true } });
  expect(e!["context"]["clickIds"]).toEqual({ fbclid: "new" });
});

test("B21 the client IP comes from trusted proxy headers only", async () => {
  const ol = client({ trusted: ["10.0.0.0/8", "fd00::/8"] });
  const node = (remoteAddress: string, xff?: string) => ({
    headers: xff === undefined ? {} : { "x-forwarded-for": xff },
    socket: { remoteAddress },
  });
  const cases: [ReturnType<typeof node>, string][] = [
    [node("10.0.0.2", "203.0.113.9, 10.0.0.7"), "203.0.113.9"],
    [node("10.0.0.2", "198.51.100.1, 203.0.113.9, 10.0.0.7"), "203.0.113.9"],
    [node("198.51.100.20", "203.0.113.9"), "198.51.100.20"],
    [node("::ffff:10.0.0.2", "2001:db8::1, fd00::5"), "2001:db8::1"],
    [node("10.0.0.2"), "10.0.0.2"],
  ];
  const ids = cases.map(([req]) => ol.fromRequest(req, {}).track("Ip Checked", {}, { userId: "u1" }));
  await ol.flush();

  const byId = new Map((await c.queued()).map((q) => [q["messageId"], q]));
  expect(ids.map((id) => byId.get(id)!["context"]["ip"])).toEqual(cases.map(([, ip]) => ip));
});

test("B23 a page's x-ol-event-id becomes the server event's id", async () => {
  const ol = client();
  const pageId = "01a29446-6ebf-71eb-a3d7-6942d445e3e2";
  const ctx = ol.fromRequest(new Request("https://shop.example/", { headers: { "x-ol-event-id": pageId } }));
  expect(ctx.track("Signed Up", {}, { userId: "u2" })).toBe(pageId);
  await ol.flush();
  expect((await c.queued()).some((q) => q["messageId"] === pageId && q["userId"] === "u2")).toBe(true);
});

test("B20 an event from fromRequest names the page the request came from, and never another site's", async () => {
  const ol = client();
  const from = (url: string, referer?: string) =>
    ol.fromRequest(new Request(url, { headers: referer ? { referer } : {} })).context["page"];
  expect(from("https://shop.example/api/order", "https://shop.example/checkout?step=2")).toEqual({
    url: "https://shop.example/checkout?step=2",
  });
  // Back from a payment page. What the address was asked with stays on the server.
  expect(from("https://shop.example/thanks?token=s3cret", "https://checkout.stripe.com/pay")).toEqual({
    url: "https://shop.example/thanks",
  });
  const node = { headers: { host: "shop.example" }, url: "/thanks?x=1", socket: { remoteAddress: "203.0.113.9" } };
  expect(ol.fromRequest(node).context["page"]).toEqual({ url: "https://shop.example/thanks" });
});

test("B396 events in any script go in requests the collector takes, however many wait", async () => {
  const failed: unknown[] = [];
  const ol = createOlanva({
    endpoint: c.endpoint,
    writeKey: c.writeKey,
    secret: c.secret!,
    flushAt: 1000,
    flushInterval: 60_000,
    onError: (err) => failed.push(err.message),
  });
  const ids = Array.from({ length: 150 }, () =>
    ol.track("Product List Viewed", { names: "\u8dd1\u978b".repeat(2000) }, { userId: "u1" }),
  );
  await ol.flush();
  expect(failed).toEqual([]);
  const got = new Set((await c.queued()).map((q) => q["messageId"]));
  expect(ids.filter((id) => !got.has(id))).toEqual([]);
});

test("B401 a collector that never answers is asked again", async () => {
  // The first request hears nothing back.
  const got: string[][] = [];
  const slow = createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      got.push(JSON.parse(body).batch.map((e: { messageId: string }) => e.messageId));
      if (got.length > 1) res.end("{}");
    });
  }).listen(0, "127.0.0.1");
  await new Promise((r) => slow.once("listening", r));
  const failed: unknown[] = [];
  const ol = createOlanva({
    endpoint: `http://127.0.0.1:${(slow.address() as AddressInfo).port}`,
    writeKey: "wk",
    timeout: 200,
    onError: (err) => failed.push(err.message),
  });
  const id = ol.track("Order Completed", {}, { userId: "u1" });
  await ol.flush();
  slow.closeAllConnections();
  slow.close();
  expect(failed).toEqual([]);
  expect(got).toEqual([[id], [id]]);
});
