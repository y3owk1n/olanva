import { expect, test } from "vitest";
import { linkedin, type LinkedInEvent } from "../src/linkedin/index.js";

const event = (n: number): LinkedInEvent => ({
  conversion: "urn:lla:llaPartnerConversion:1",
  conversionHappenedAt: 1796119200000,
  eventId: `e-${n}`,
  user: { ids: { SHA256_EMAIL: "a".repeat(64) } },
});

test("B217 a batch LinkedIn refuses goes again without each event it names, and those go dead", async () => {
  const bodies: { elements: { eventId: string; user: unknown }[] }[] = [];
  const headers: Headers[] = [];
  // LinkedIn names the first bad event of each request: e-1, then e-3.
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as (typeof bodies)[number];
    bodies.push(body);
    headers.push(new Headers(init.headers));
    const bad = body.elements.findIndex((e) => e.eventId === "e-1" || e.eventId === "e-3");
    return bad < 0
      ? new Response(null, { status: 201 })
      : new Response(
          JSON.stringify({
            status: 400,
            message: `/elements/${bad} batchIndex: ${bad} Conversion time should be within 90 days.`,
          }),
          { status: 400 },
        );
  }) as unknown as typeof fetch;
  const s = linkedin.settings.parse({ accessToken: "AQ".padEnd(40, "x"), conversions: { "Order Completed": "1" } });
  const results = await linkedin.server!.send([0, 1, 2, 3].map(event), s, { fetch: fakeFetch, now: () => new Date() });
  expect(bodies.map((b) => b.elements.map((e) => e.eventId))).toEqual([
    ["e-0", "e-1", "e-2", "e-3"],
    ["e-0", "e-2", "e-3"],
    ["e-0", "e-2"],
  ]);
  expect(bodies[0]!.elements[0]!.user).toEqual({ userIds: [{ idType: "SHA256_EMAIL", idValue: "a".repeat(64) }] });
  expect(headers[0]!.get("x-restli-method")).toBe("BATCH_CREATE");
  expect(results.map((r) => r.ok)).toEqual([true, false, true, false]);
  expect(results[3]).toMatchObject({ retryable: false, error: { message: expect.stringContaining("within 90 days") } });
});

test("B217 when LinkedIn names more bad events than there are rounds, the good ones are retried later, not dead", async () => {
  // Six bad events, one named per request.
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    const ids = (JSON.parse(String(init.body)) as { elements: { eventId: string }[] }).elements.map((e) => e.eventId);
    const bad = ids.findIndex((id) => Number(id.slice(2)) >= 10);
    return bad < 0
      ? new Response(null, { status: 201 })
      : new Response(JSON.stringify({ message: `batchIndex: ${bad} bad` }), { status: 400 });
  }) as unknown as typeof fetch;
  const s = linkedin.settings.parse({ accessToken: "AQ".padEnd(40, "x"), conversions: { "Order Completed": "1" } });
  const results = await linkedin.server!.send([0, 10, 11, 12, 13, 14, 15, 1].map(event), s, {
    fetch: fakeFetch,
    now: () => new Date(),
  });
  expect(results.map((r) => (r.ok ? "sent" : r.retryable ? "retry" : "dead"))).toEqual([
    "retry",
    "dead",
    "dead",
    "dead",
    "dead",
    "dead",
    "retry",
    "retry",
  ]);
});
