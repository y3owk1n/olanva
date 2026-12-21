import { expect, test } from "vitest";
import { microsoftAds } from "../src/microsoft-ads/index.js";

const event = (n: number) => ({ eventType: "custom", eventId: `e-${n}`, eventName: "purchase", eventTime: 1796119200, userData: { em: "a".repeat(64) } });

test("B218 an event Microsoft names in its validation errors goes dead alone and the others count as sent", async () => {
  const calls: { url: string; body: { data: unknown[]; continueOnValidationError: boolean } }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ eventsReceived: 2, error: { code: "ValidationError", details: [{ index: 1, propertyName: "data[1].eventTime", errorMessage: "out of range", errorCode: "InvalidEventTime", isWarning: false }, { index: 0, propertyName: "data[0].userData.em", errorMessage: "not a hash", isWarning: true }] } }), { status: 200 });
  }) as unknown as typeof fetch;
  const s = microsoftAds.settings.parse({ tagId: "123456789", apiToken: "mt".padEnd(30, "x") });
  const results = await microsoftAds.server!.send([event(0), event(1), event(2)], s, { fetch: fakeFetch, now: () => new Date() });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe("https://capi.uet.microsoft.com/v1/123456789/events");
  expect(calls[0]!.body.continueOnValidationError).toBe(true);
  expect(results.map((r) => r.ok)).toEqual([true, false, true]);
  expect(results[1]).toMatchObject({ retryable: false, error: { message: "data[1].eventTime: out of range" } });
});
