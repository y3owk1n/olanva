import { expect, test } from "vitest";
import { mixpanel } from "../src/mixpanel/index.js";

const event = (n: number) => ({
  event: "Order Completed",
  properties: { time: 1796119200000, distinct_id: "u1", $insert_id: `id-${n}` },
});

test("B32 a Mixpanel record named in failed_records goes dead alone and the others count as sent", async () => {
  const calls: { url: string; auth: string | null }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization") });
    return new Response(
      JSON.stringify({
        code: 400,
        error: "some data points in the request failed validation",
        failed_records: [{ index: 1, $insert_id: "id-1", field: "properties.time", message: "time is in the future" }],
        num_records_imported: 2,
        status: "Bad Request",
      }),
      { status: 400 },
    );
  }) as unknown as typeof fetch;
  const settings = mixpanel.settings.parse({ token: "tok", host: "https://api-eu.mixpanel.com" });
  const results = await mixpanel.server!.send([event(0), event(1), event(2)], settings, {
    fetch: fakeFetch,
    now: () => new Date(),
  });
  expect(calls).toEqual([{ url: "https://api-eu.mixpanel.com/import?strict=1", auth: `Basic ${btoa("tok:")}` }]);
  expect(results.map((r) => r.ok)).toEqual([true, false, true]);
  expect(results[1]).toMatchObject({
    retryable: false,
    error: { message: "time is in the future", field: "properties.time" },
  });
});
