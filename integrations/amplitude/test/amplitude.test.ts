import { expect, test } from "vitest";
import { amplitude } from "../src/amplitude/index.js";

const event = (n: number) => ({
  event_type: "Signed Up",
  user_id: "u1",
  time: n === 1 || n === 3 ? -1 : 1796119200000,
  insert_id: `e-${n}`,
});

test("B219 an event Amplitude names as invalid goes dead alone and the rest are sent again until none is named", async () => {
  const calls: { url: string; body: { events: { insert_id: string; time: number }[] } }[] = [];
  // Amplitude names only the first event with a bad time.
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as (typeof calls)[number]["body"];
    calls.push({ url, body });
    const bad = body.events.findIndex((e) => e.time < 0);
    return bad < 0
      ? new Response(JSON.stringify({ code: 200, events_ingested: body.events.length }), { status: 200 })
      : new Response(
          JSON.stringify({
            code: 400,
            error: "Invalid field values on some events",
            events_with_invalid_fields: { time: [bad] },
          }),
          { status: 400 },
        );
  }) as unknown as typeof fetch;
  const s = amplitude.settings.parse({ apiKey: "0123456789abcdef0123456789abcdef", region: "eu" });
  const results = await amplitude.server!.send([0, 1, 2, 3].map(event), s, { fetch: fakeFetch, now: () => new Date() });
  expect(calls[0]!.url).toBe("https://api.eu.amplitude.com/2/httpapi");
  expect(calls.map((c) => c.body.events.map((e) => e.insert_id))).toEqual([
    ["e-0", "e-1", "e-2", "e-3"],
    ["e-0", "e-2", "e-3"],
    ["e-0", "e-2"],
  ]);
  expect(results.map((r) => r.ok)).toEqual([true, false, true, false]);
  expect(results[1]).toMatchObject({ retryable: false, error: { message: "Invalid field values on some events" } });
});
