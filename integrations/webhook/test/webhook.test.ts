import { expect, test } from "vitest";
import { webhook } from "../src/webhook/index.js";

test("B230 one event per request posts each event as the body and answers each on its own", async () => {
  const bodies: unknown[] = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    return new Response("{}", { status: body.messageId === "m2" ? 500 : 200 });
  }) as unknown as typeof fetch;
  const settings = webhook.settings.parse({ url: "https://hooks.example/fw", each: true });
  const events = ["m1", "m2", "m3"].map((messageId) => ({ type: "track", event: "Order Completed", messageId }));
  const results = await webhook.server!.send(events, settings, { fetch: fakeFetch, now: () => new Date() });
  expect(bodies).toHaveLength(3);
  expect(bodies).toEqual(expect.arrayContaining(events));
  expect(results.map((r) => r.ok)).toEqual([true, false, true]);
});
