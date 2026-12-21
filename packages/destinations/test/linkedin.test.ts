import { expect, test } from "vitest";
import { linkedin, type LinkedInEvent } from "../src/linkedin/index.js";

const event = (n: number): LinkedInEvent => ({ conversion: "urn:lla:llaPartnerConversion:1", conversionHappenedAt: 1796119200000, eventId: `e-${n}`, user: { ids: { SHA256_EMAIL: "a".repeat(64) } } });

test("B217 a batch LinkedIn refuses for one event goes again without it, and that one goes dead", async () => {
  const bodies: { elements: { eventId: string; user: unknown }[] }[] = [];
  const headers: Headers[] = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    headers.push(new Headers(init.headers));
    return bodies.length === 1
      ? new Response(JSON.stringify({ status: 400, message: "/elements/1 batchIndex: 1 Conversion time should be within 90 days." }), { status: 400 })
      : new Response(null, { status: 201 });
  }) as unknown as typeof fetch;
  const s = linkedin.settings.parse({ accessToken: "AQ".padEnd(40, "x"), conversions: { "Order Completed": "1" } });
  const results = await linkedin.server!.send([event(0), event(1), event(2)], s, { fetch: fakeFetch, now: () => new Date() });
  expect(bodies.map((b) => b.elements.map((e) => e.eventId))).toEqual([["e-0", "e-1", "e-2"], ["e-0", "e-2"]]);
  expect(bodies[0]!.elements[0]!.user).toEqual({ userIds: [{ idType: "SHA256_EMAIL", idValue: "a".repeat(64) }] });
  expect(headers[0]!.get("x-restli-method")).toBe("BATCH_CREATE");
  expect(results.map((r) => r.ok)).toEqual([true, false, true]);
  expect(results[1]).toMatchObject({ retryable: false, error: { message: expect.stringContaining("within 90 days") } });
});
