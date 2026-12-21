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
let n = 0;
const person = (name: string, traits: object, context: object) => ({ type: "identify", messageId: `${name}-${++n}`, userId: `u-${name}`, traits, context });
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

// A tool that updates only the people it already has (D29): its people, their attributes, and
// who is in the audience.
type Tool = { fetch: typeof fetch; people: Map<string, Record<string, unknown>>; members: () => string[] };

// Customer.io's Track and App APIs as its docs describe them: manual segments that skip unknown
// people, identify with _update that never creates, and suppress.
function fakeCustomerio(): Tool {
  const people = new Map<string, Record<string, unknown>>([["jo@shop.example", {}], ["bo@shop.example", {}]]);
  const segments = new Map<string, { name: string; ids: Set<string> }>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (new Headers(init?.headers).get("authorization") !== "Bearer sk_us_secret0123") return Response.json({ meta: { errors: ["unauthorized"] } }, { status: 401 });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.host === "api.customer.io" && url.pathname === "/v1/segments") {
      if (method === "GET") return Response.json({ segments: [...segments].map(([id, x]) => ({ id: Number(id), name: x.name, type: "manual" })) });
      const id = String(segments.size + 1);
      segments.set(id, { name: body.segment.name, ids: new Set() });
      return Response.json({ segment: { id: Number(id) } });
    }
    expect(url.host).toBe("track.customer.io");
    const seg = /^\/api\/v1\/segments\/(\d+)\/(add|remove)_customers$/.exec(url.pathname);
    if (seg) {
      expect(url.searchParams.get("id_type")).toBe("email");
      for (const id of body.ids) if (seg[2] === "remove") segments.get(seg[1]!)!.ids.delete(id);
      else if (people.has(id)) segments.get(seg[1]!)!.ids.add(id);
      return Response.json({});
    }
    const person = /^\/api\/v1\/customers\/([^/]+)(\/suppress)?$/.exec(url.pathname);
    if (person) {
      const email = decodeURIComponent(person[1]!);
      if (person[2]) {
        people.delete(email);
        for (const x of segments.values()) x.ids.delete(email);
      } else {
        expect(body._update).toBe(true);
        const { _update, ...attrs } = body;
        if (people.has(email)) Object.assign(people.get(email)!, attrs);
      }
      return Response.json({});
    }
    return Response.json({ meta: { errors: [`unexpected ${method} ${url.pathname}`] } }, { status: 404 });
  };
  return { fetch, people, members: () => [...segments.values()].filter((x) => x.name === "Recent buyers").flatMap((x) => [...x.ids]).sort() };
}

// Braze's /users/track and /users/delete as its docs describe them, keyed by email.
function fakeBraze(): Tool {
  const people = new Map<string, Record<string, unknown>>([["jo@shop.example", {}], ["bo@shop.example", {}]]);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://rest.fra-01.braze.eu");
    if (new Headers(init?.headers).get("authorization") !== "Bearer braze-key-0123456789abcdef") return Response.json({ message: "Invalid API key" }, { status: 401 });
    const body = JSON.parse(String(init!.body));
    if (url.pathname === "/users/track") {
      for (const { email, _update_existing_only, ...attrs } of body.attributes) {
        expect(_update_existing_only).toBe(true);
        const p = people.get(email);
        if (!p) continue;
        for (const [k, v] of Object.entries(attrs)) if (v === null) delete p[k];
          else p[k] = v;
      }
      return Response.json({ message: "success", attributes_processed: body.attributes.length }, { status: 201 });
    }
    if (url.pathname === "/users/delete") {
      for (const { email } of body.email_addresses) people.delete(email);
      return Response.json({ message: "success", deleted: body.email_addresses.length }, { status: 201 });
    }
    return Response.json({ message: `unexpected ${url.pathname}` }, { status: 404 });
  };
  return { fetch, people, members: () => [...people].filter(([, p]) => p.fw_recent_buyers === true).map(([e]) => e).sort() };
}

const tools = [
  { name: "Customer.io", module: "customerio", secrets: { apiKey: "sk_us_secret0123" }, settings: {}, reserved: "unsubscribed", fake: fakeCustomerio },
  { name: "Braze", module: "braze", secrets: { apiKey: "braze-key-0123456789abcdef" }, settings: { instance: "https://rest.fra-01.braze.eu" }, reserved: "email_subscribe", fake: fakeBraze },
];

test.each(tools)("B190 an audience synced to $name adds and removes the people it already has, never makes one, and updates chosen traits", async (tool) => {
  const v = tool.fake();
  const s = await shop(
    h,
    {
      destinations: { tool: { module: tool.module, connection: "tool", settings: { ...tool.settings, traits: ["first_name", "plan", tool.reserved] }, purposes: ["marketing"] } },
      audiences: { buyers: { name: "Recent buyers", rule: buyers, destinations: ["tool"] } },
    },
    { tool: { module: tool.module, secrets: tool.secrets } },
    v.fetch,
  );
  expect((await s.publish()).status).toBe(200);
  await s.collect([
    // A trait named like the tool's own subscription field never reaches it.
    person("jo", { email: "jo@shop.example", first_name: "Jo", plan: "pro", [tool.reserved]: "yes" }, ads),
    ...s.shopper("jo", null, ads, [2]),
    person("bo", { email: "bo@shop.example", first_name: "Bo" }, ads),
    ...s.shopper("bo", null, ads, [2]),
    // A buyer the tool has never seen stays unknown to it.
    person("cy", { email: "cy@shop.example", first_name: "Cy" }, ads),
    ...s.shopper("cy", null, ads, [2]),
  ]);
  await s.run();
  expect(v.members()).toEqual(["bo@shop.example", "jo@shop.example"]);
  expect(v.people.has("cy@shop.example")).toBe(false);
  expect(v.people.get("jo@shop.example")).toMatchObject({ first_name: "Jo", plan: "pro" });
  expect(v.people.get("jo@shop.example")).not.toHaveProperty(tool.reserved);

  await s.collect([person("jo", { plan: "max" }, ads), person("bo", {}, consent("analytics"))]);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(v.people.get("jo@shop.example")).toMatchObject({ plan: "max" });
  expect(v.members()).toEqual(["jo@shop.example"]);
  expect(v.people.has("bo@shop.example")).toBe(true);

  const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, { kind: "erase", type: "email", value: "jo@shop.example" });
  await runPrivacy({ ...(await s.deps()), now: () => new Date() });
  const report = (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report.destinations;
  expect(report).toEqual([expect.objectContaining({ destination: "tool", status: "requested" })]);
  expect(v.people.has("jo@shop.example")).toBe(false);
});
