import { expect, test } from "vitest";
import { snapchat } from "../src/snapchat/index.js";

test("B232 a test goes through Snap's validate endpoint and shows which events it refuses", async () => {
  const urls: string[] = [];
  const fakeFetch = (async (url: string) => {
    urls.push(url);
    const body = {
      status: "INVALID",
      test_event: true,
      reason: "Some events are invalid",
      event_logs: [{ event: 1, status: "INVALID", errors: { codes: [400], error_msgs: ["Invalid currency"] } }],
    };
    return new Response(JSON.stringify(body), { status: 400 });
  }) as unknown as typeof fetch;
  const settings = snapchat.settings.parse({ pixelId: "a1b2c3d4-e5f6-7890", accessToken: "snap".padEnd(40, "x") });
  const events = [{ event_name: "PAGE_VIEW" }, { event_name: "PURCHASE" }];
  const results = await snapchat.server!.send(events, settings, { fetch: fakeFetch, now: () => new Date(), test: {} });
  expect(urls).toEqual([
    `https://tr.snapchat.com/v3/a1b2c3d4-e5f6-7890/events/validate?access_token=${"snap".padEnd(40, "x")}`,
  ]);
  expect(results.map((r) => r.ok)).toEqual([true, false]);
  expect(results[1]).toMatchObject({ retryable: false, error: { message: "Invalid currency" } });
});

test("B232 a live batch Snap refuses fails whole, so no event in it counts as sent", async () => {
  const fakeFetch = (async () =>
    new Response(
      JSON.stringify({ status: "INVALID", reason: "Bad request", event_logs: [{ event: 1, status: "INVALID" }] }),
      { status: 400 },
    )) as unknown as typeof fetch;
  const settings = snapchat.settings.parse({ pixelId: "a1b2c3d4-e5f6-7890", accessToken: "snap".padEnd(40, "x") });
  const results = await snapchat.server!.send([{ event_name: "PAGE_VIEW" }, { event_name: "PURCHASE" }], settings, {
    fetch: fakeFetch,
    now: () => new Date(),
  });
  expect(results.map((r) => r.ok)).toEqual([false, false]);
  expect(results[0]).toMatchObject({ retryable: false, error: { message: "Bad request" } });
});
