import { expect, test } from "vitest";
import { tiktok } from "../src/tiktok/index.js";

const [pixel, offline] = ["web-token".padEnd(30, "x"), "offline-token".padEnd(30, "x")];
const settings = (more: object = {}) =>
  tiktok.settings.parse({
    pixelCode: "C9ABCDEF1234567890",
    accessToken: pixel,
    offlineEventSetId: "7481671978261495824",
    ...more,
  });
const sale = (more: Record<string, unknown> = {}, context: Record<string, unknown> = {}) =>
  ({
    type: "track",
    event: "Order Completed",
    messageId: "off-1",
    timestamp: "2026-12-01T10:00:00.000Z",
    properties: { value: 80, currency: "USD" },
    context: { offline: "store", traits: { email: "ann@shop.example" }, ...context },
    ...more,
  }) as never;

test("B264 store sales go to TikTok's offline event set with its own token, apart from the site's in one batch", async () => {
  const asked: { token: string | null; body: any }[] = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    asked.push({ token: new Headers(init.headers).get("access-token"), body: JSON.parse(String(init.body)) });
    const refused = asked.length === 2;
    return new Response(
      JSON.stringify(refused ? { code: 40002, message: "Invalid event set" } : { code: 0, message: "OK" }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const s = settings({ offlineAccessToken: offline });
  const web = tiktok.map(
    {
      type: "track",
      event: "Order Completed",
      messageId: "web-1",
      properties: { value: 5, currency: "USD", url: "https://shop.example/thanks" },
    } as never,
    s,
  );
  const results = await tiktok.server!.send([web, tiktok.map(sale(), s), web], s, {
    fetch: fakeFetch,
    now: () => new Date(),
  });
  expect(asked.map((a) => [a.token, a.body.event_source, a.body.event_source_id, a.body.data.length])).toEqual([
    [pixel, "web", "C9ABCDEF1234567890", 2],
    [offline, "offline", "7481671978261495824", 1],
  ]);
  expect(Object.keys(asked[1]!.body.data[0]).sort()).toEqual(["event", "event_id", "event_time", "properties", "user"]);
  // Each event has its own source's answer.
  expect(results.map((r) => r.ok)).toEqual([true, false, true]);
});

test("B264 a sale TikTok's offline event set can't take says why", () => {
  const s = settings();
  expect(tiktok.skip!(sale(), s)).toBeUndefined();
  expect(tiktok.skip!(sale({ event: "Deal Won" }), s)).toBeUndefined();
  expect(tiktok.skip!(sale(), settings({ offlineEventSetId: undefined }))).toMatch(
    /once its offline event set is added/,
  );
  expect(tiktok.skip!(sale({ event: "Order Refunded" }), s)).toMatch(/only its own event names/);
  expect(tiktok.skip!(sale({}, { traits: {} }), s)).toMatch(/email or phone/);
  expect(tiktok.skip!(sale({}, { consent: { purposes: [], signals: { gpc: true } } }), s)).toMatch(
    /asked not to have their data shared/,
  );
});
