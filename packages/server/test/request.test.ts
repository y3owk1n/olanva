import { encodeFwConsent, encodeFwId } from "@fluxwren/cookies";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createFluxwren } from "../src/index.js";
import { startCollector } from "./collector.js";

let c: Awaited<ReturnType<typeof startCollector>>;

beforeAll(async () => {
  c = await startCollector();
});
afterAll(async () => {
  await c.close();
});

const client = (ip?: Parameters<typeof createFluxwren>[0]["ip"]) =>
  createFluxwren({ endpoint: c.endpoint, writeKey: c.writeKey, secret: c.secret, workspaceId: c.workspaceId, ...(ip ? { ip } : {}) });

test("B20 an event from fromRequest carries the browser's ids, session, consent, click ids and cookies", async () => {
  const fw = client();
  const fwId = encodeFwId({ a: "anon-1", s: { id: "sess-1", st: Date.UTC(2026, 11, 20, 9), at: Date.UTC(2026, 11, 20, 9, 5) }, c: { gclid: { v: "Cj0K", t: Date.now() } } });
  const fwConsent = encodeFwConsent({ p: ["analytics", "marketing"], t: 1, cv: "v3" });
  const req = new Request("https://shop.example/checkout", {
    headers: {
      cookie: `fw_id=${fwId}; fw_consent=${fwConsent}; _fbp=fb.1.1.2; _ga=GA1.1.3.4; _ga_ABC=GS1.1.5; theme=dark`,
      "user-agent": "Mozilla/5.0 Test",
    },
  });
  const id = fw.fromRequest(req).track("Order Completed", { total: 10 });
  await fw.flush();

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
  const fw = client();
  const old = Date.now() - 91 * 86_400_000;
  const fwId = encodeFwId({ a: "anon-2", c: { gclid: { v: "old", t: old }, fbclid: { v: "new", t: Date.now() } } });
  const fwConsent = encodeFwConsent({ p: ["necessary", "analytics"], t: 1, cv: "1" });
  const req = new Request("https://shop.example/checkout", { headers: { cookie: `fw_id=${fwId}; fw_consent=${fwConsent}`, "sec-gpc": "1" } });
  const id = fw.fromRequest(req).track("Order Paid");
  await fw.flush();
  const [e] = (await c.queued()).filter((q) => q["messageId"] === id);
  expect(e!["context"]["consent"]).toEqual({ purposes: ["necessary", "analytics"], signals: { gpc: true } });
  expect(e!["context"]["clickIds"]).toEqual({ fbclid: "new" });
});

test("B21 the client IP comes from trusted proxy headers only", async () => {
  const fw = client({ trusted: ["10.0.0.0/8", "fd00::/8"] });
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
  const ids = cases.map(([req]) => fw.fromRequest(req, {}).track("Ip Checked", {}, { userId: "u1" }));
  await fw.flush();

  const byId = new Map((await c.queued()).map((q) => [q["messageId"], q]));
  expect(ids.map((id) => byId.get(id)!["context"]["ip"])).toEqual(cases.map(([, ip]) => ip));
});

test("B23 a page's x-fw-event-id becomes the server event's id", async () => {
  const fw = client();
  const pageId = "01a29446-6ebf-71eb-a3d7-6942d445e3e2";
  const ctx = fw.fromRequest(new Request("https://shop.example/", { headers: { "x-fw-event-id": pageId } }));
  expect(ctx.track("Signed Up", {}, { userId: "u2" })).toBe(pageId);
  await fw.flush();
  expect((await c.queued()).some((q) => q["messageId"] === pageId && q["userId"] === "u2")).toBe(true);
});
