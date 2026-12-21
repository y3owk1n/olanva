import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { runPrivacy } from "@fluxwren/worker";
import { harness } from "./harness.js";
import { ads, consent, shop } from "./shop.js";

vi.setConfig({ testTimeout: 30_000 });

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => {
  await h.close();
});

const buyers = { event: "Order Completed", days: 30 };
const KEY = "pk_0123456789abcdefghij0123456789";

// Klaviyo's API as its docs describe it (prd/research/engagement-klaviyo-customerio-braze.md):
// lists of profile ids, a bulk import that adds by email, lookups by email, deletion jobs.
function fakeKlaviyo() {
  const profiles = new Map<string, { id: string; email: string; properties: Record<string, unknown> }>();
  const lists = new Map<string, { name: string; members: Set<string> }>();
  const calls: { method: string; path: string; body?: any }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== `Klaviyo-API-Key ${KEY}`) return Response.json({ errors: [{ status: 401, title: "Not authenticated" }] }, { status: 401 });
    expect(headers.get("revision")).toBe("2026-10-15");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, ...(body && { body }) });
    const filter = url.searchParams.get("filter") ?? "";
    if (url.pathname === "/api/lists" && method === "GET") {
      const name = /^equals\(name,"(.*)"\)$/.exec(filter)?.[1];
      return Response.json({ data: [...lists].filter(([, l]) => l.name === name).map(([id, l]) => ({ type: "list", id, attributes: { name: l.name } })) });
    }
    if (url.pathname === "/api/lists" && method === "POST") {
      const id = `L${lists.size + 1}`;
      lists.set(id, { name: body.data.attributes.name, members: new Set() });
      return Response.json({ data: { type: "list", id } }, { status: 201 });
    }
    if (url.pathname === "/api/profile-bulk-import-jobs") {
      const list = lists.get(body.data.relationships.lists.data[0].id)!;
      for (const { attributes: a } of body.data.attributes.profiles.data) {
        const p = profiles.get(a.email) ?? { id: `P${profiles.size + 1}`, email: a.email, properties: {} };
        Object.assign(p.properties, a.properties ?? {});
        profiles.set(a.email, p);
        list.members.add(p.id);
      }
      return Response.json({ data: { type: "profile-bulk-import-job", id: "J1", attributes: { status: "queued" } } }, { status: 202 });
    }
    if (url.pathname === "/api/profiles") {
      const wanted = [...filter.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      return Response.json({ data: [...profiles.values()].filter((p) => wanted.includes(p.email)).map((p) => ({ type: "profile", id: p.id })), links: {} });
    }
    const rel = /^\/api\/lists\/(\w+)\/relationships\/profiles$/.exec(url.pathname);
    if (rel && method === "DELETE") {
      for (const { id } of body.data) lists.get(rel[1]!)!.members.delete(id);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/data-privacy-deletion-jobs") {
      const p = profiles.get(body.data.attributes.profile.data.attributes.email);
      if (p) {
        profiles.delete(p.email);
        for (const l of lists.values()) l.members.delete(p.id);
      }
      return new Response(null, { status: 202 });
    }
    return Response.json({ errors: [{ status: 404, title: `unexpected ${method} ${url.pathname}` }] }, { status: 404 });
  };
  const members = (name: string) => {
    const list = [...lists.values()].find((l) => l.name === name);
    return [...profiles.values()].filter((p) => list?.members.has(p.id)).map((p) => p.email).sort();
  };
  return { fetch, profiles, lists, calls, members };
}

test("B190 an audience synced to Klaviyo adds and removes members as they join and leave, and chosen traits update on the profile", async () => {
  const k = fakeKlaviyo();
  const s = await shop(
    h,
    {
      destinations: { klaviyo: { module: "klaviyo", connection: "klaviyo", settings: { traits: ["first_name", "plan"] }, purposes: ["marketing"] } },
      audiences: { buyers: { name: "Recent buyers", rule: buyers, destinations: ["klaviyo"] } },
    },
    { klaviyo: { module: "klaviyo", secrets: { apiKey: KEY } } },
    k.fetch,
  );
  expect((await s.publish()).status).toBe(200);
  const person = (name: string, traits: object, context: object) => ({ type: "identify", messageId: `${name}-${JSON.stringify(traits)}`, userId: `u-${name}`, traits, context });
  await s.collect([
    person("jo", { email: "Jo@Shop.example", first_name: "Jo", plan: "pro", secret_note: "not chosen" }, ads),
    ...s.shopper("jo", null, ads, [2]),
    person("bo", { email: "bo@shop.example", first_name: "Bo" }, ads),
    ...s.shopper("bo", null, ads, [2]),
    // A buyer who never allowed marketing is not sent (B112).
    person("ann", { email: "ann@shop.example" }, consent("analytics")),
    ...s.shopper("ann", null, consent("analytics"), [2]),
  ]);
  await s.run();
  expect(k.members("Recent buyers")).toEqual(["bo@shop.example", "jo@shop.example"]);
  // Only the traits the destination chose, as the profile keeps them.
  expect(k.profiles.get("jo@shop.example")!.properties).toEqual({ first_name: "Jo", plan: "pro" });
  expect((await s.audiences())[0].destinations[0]).toMatchObject({ destination: "klaviyo", vendor: { status: "synced" }, lastError: null });

  // A changed trait goes out for that person only.
  await s.collect([person("jo", { plan: "max" }, ads)]);
  const imports = () => k.calls.filter((c) => c.path === "/api/profile-bulk-import-jobs");
  const before = imports().length;
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(imports().slice(before).flatMap((c) => c.body.data.attributes.profiles.data.map((p: any) => p.attributes.email))).toEqual(["jo@shop.example"]);
  expect(k.profiles.get("jo@shop.example")!.properties).toEqual({ first_name: "Jo", plan: "max" });

  // Bo withdraws marketing and leaves the list. Their Klaviyo profile stays.
  await s.collect([person("bo", {}, consent("analytics"))]);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(k.members("Recent buyers")).toEqual(["jo@shop.example"]);
  expect(k.profiles.has("bo@shop.example")).toBe(true);

  // An erasure asks Klaviyo to delete Jo, and nothing of Jo is sent again.
  const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, { kind: "erase", type: "email", value: "jo@shop.example" });
  await runPrivacy({ ...(await s.deps()), now: () => new Date() });
  const report = (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report.destinations;
  expect(report).toEqual([expect.objectContaining({ destination: "klaviyo", status: "requested" })]);
  expect(k.profiles.has("jo@shop.example")).toBe(false);
  const sent = k.calls.length;
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(k.calls.slice(sent).filter((c) => c.method !== "GET")).toEqual([]);
  expect(k.members("Recent buyers")).toEqual([]);
});
