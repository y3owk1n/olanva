import { expect, test } from "vitest";
import { microsoftAds } from "../src/microsoft-ads/index.js";

const event = (n: number) => ({
  eventType: "custom",
  eventId: `e-${n}`,
  eventName: "purchase",
  eventTime: 1796119200,
  userData: { em: "a".repeat(64) },
});
const s = microsoftAds.settings.parse({ tagId: "123456789", apiToken: "mt".padEnd(30, "x") });
const send = (status: number, body: unknown) => {
  const calls: { url: string; body: { data: unknown[]; continueOnValidationError: boolean } }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return {
    calls,
    results: microsoftAds.server!.send([0, 1, 2].map(event), s, { fetch: fakeFetch, now: () => new Date() }),
  };
};
const named = [
  {
    index: 1,
    propertyName: "data[1].eventTime",
    errorMessage: "out of range",
    errorCode: "InvalidEventTime",
    isWarning: false,
  },
  { index: 0, propertyName: "data[0].userData.em", errorMessage: "not a hash", isWarning: true },
];

test("B218 an event Microsoft names in its validation errors goes dead alone and, when Microsoft took the request, the others count as sent", async () => {
  const took = send(200, { eventsReceived: 2, error: { code: "ValidationError", details: named } });
  const results = await took.results;
  expect(took.calls).toHaveLength(1);
  expect(took.calls[0]!.url).toBe("https://capi.uet.microsoft.com/v1/123456789/events");
  expect(took.calls[0]!.body.continueOnValidationError).toBe(true);
  expect(results.map((r) => r.ok)).toEqual([true, false, true]);
  expect(results[1]).toMatchObject({ retryable: false, error: { message: "data[1].eventTime: out of range" } });

  // A 400 kept nothing, so the events it did not name are not sent either.
  const refused = await send(400, { error: { code: "ValidationError", message: "no valid events", details: named } })
    .results;
  expect(refused.map((r) => r.ok)).toEqual([false, false, false]);
});
