import { expect, test } from "vitest";
import { amplitude } from "../src/amplitude/index.js";

const event = (n: number) => ({ event_type: "Signed Up", user_id: "u1", time: 1796119200000, insert_id: `e-${n}` });

test("B219 an event Amplitude names as invalid goes dead alone and the rest of its batch is sent again once", async () => {
  const calls: { url: string; body: { api_key: string; events: { insert_id: string }[] } }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return calls.length === 1
      ? new Response(JSON.stringify({ code: 400, error: "Invalid field values on some events", events_with_invalid_fields: { time: [1] } }), { status: 400 })
      : new Response(JSON.stringify({ code: 200, events_ingested: 2 }), { status: 200 });
  }) as unknown as typeof fetch;
  const s = amplitude.settings.parse({ apiKey: "0123456789abcdef0123456789abcdef", region: "eu" });
  const results = await amplitude.server!.send([event(0), event(1), event(2)], s, { fetch: fakeFetch, now: () => new Date() });
  expect(calls.map((c) => c.url)).toEqual(["https://api.eu.amplitude.com/2/httpapi", "https://api.eu.amplitude.com/2/httpapi"]);
  expect(calls[1]!.body.events.map((e) => e.insert_id)).toEqual(["e-0", "e-2"]);
  expect(results.map((r) => r.ok)).toEqual([true, false, true]);
  expect(results[1]).toMatchObject({ retryable: false, error: { message: "Invalid field values on some events" } });
});
