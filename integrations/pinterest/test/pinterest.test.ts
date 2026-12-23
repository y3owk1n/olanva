import { expect, test } from "vitest";
import { pinterest } from "../src/pinterest/index.js";

test("B233 an event Pinterest marks as failed goes dead alone, and a test is sent with test=true", async () => {
  const calls: { url: string; auth: string | null }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization") });
    const body = {
      num_events_received: 2,
      num_events_processed: 1,
      events: [
        { status: "processed", error_message: null },
        { status: "failed", error_message: "event_time is too old" },
      ],
    };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  const settings = pinterest.settings.parse({ adAccountId: "549755885175", accessToken: "pina_".padEnd(40, "x") });
  const results = await pinterest.server!.send([{ event_name: "page_visit" }, { event_name: "checkout" }], settings, {
    fetch: fakeFetch,
    now: () => new Date(),
    test: {},
  });
  expect(calls).toEqual([
    {
      url: "https://api.pinterest.com/v5/ad_accounts/549755885175/events?test=true",
      auth: `Bearer ${"pina_".padEnd(40, "x")}`,
    },
  ]);
  expect(results.map((r) => r.ok)).toEqual([true, false]);
  expect(results[1]).toMatchObject({ retryable: false, error: { message: "event_time is too old" } });
});
