import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { runPrivacy } from "@olanva/worker";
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
const person = (name: string, traits: object, context: object) => ({
  type: "identify",
  messageId: `${name}-${++n}`,
  userId: `u-${name}`,
  traits,
  context,
});
const KEY = "pk_0123456789abcdefghij0123456789";

// Klaviyo's API as its docs describe it (prd/research/engagement-klaviyo-customerio-braze.md):
// lists of profile ids, a bulk import that adds by email, lookups by email, deletion jobs.
function fakeKlaviyo() {
  const profiles = new Map<
    string,
    { id: string; email: string; own: Record<string, unknown>; properties: Record<string, unknown> }
  >();
  const lists = new Map<string, { name: string; members: Set<string> }>();
  const calls: { method: string; path: string; body?: any }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== `Klaviyo-API-Key ${KEY}`)
      return Response.json({ errors: [{ status: 401, title: "Not authenticated" }] }, { status: 401 });
    expect(headers.get("revision")).toBe("2026-10-15");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname, ...(body && { body }) });
    const filter = url.searchParams.get("filter") ?? "";
    if (url.pathname === "/api/lists" && method === "GET") {
      const name = /^equals\(name,"(.*)"\)$/.exec(filter)?.[1];
      return Response.json({
        data: [...lists]
          .filter(([, l]) => l.name === name)
          .map(([id, l]) => ({ type: "list", id, attributes: { name: l.name } })),
      });
    }
    if (url.pathname === "/api/lists" && method === "POST") {
      const id = `L${lists.size + 1}`;
      lists.set(id, { name: body.data.attributes.name, members: new Set() });
      return Response.json({ data: { type: "list", id } }, { status: 201 });
    }
    if (url.pathname === "/api/profile-bulk-import-jobs") {
      const list = lists.get(body.data.relationships.lists.data[0].id)!;
      for (const { attributes: a } of body.data.attributes.profiles.data) {
        const p = profiles.get(a.email) ?? { id: `P${profiles.size + 1}`, email: a.email, own: {}, properties: {} };
        const { email: _, properties, ...own } = a;
        Object.assign(p.properties, properties ?? {});
        Object.assign(p.own, own);
        profiles.set(a.email, p);
        list.members.add(p.id);
      }
      return Response.json(
        { data: { type: "profile-bulk-import-job", id: "J1", attributes: { status: "queued" } } },
        { status: 202 },
      );
    }
    if (url.pathname === "/api/profile-bulk-import-jobs/J1")
      return Response.json({
        data: {
          type: "profile-bulk-import-job",
          id: "J1",
          attributes: { status: "complete", completed_count: 1, failed_count: 0 },
        },
      });
    if (url.pathname === "/api/profiles") {
      const wanted = [...filter.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
      return Response.json({
        data: [...profiles.values()]
          .filter((p) => wanted.includes(p.email))
          .map((p) => ({ type: "profile", id: p.id })),
        links: {},
      });
    }
    const rel = /^\/api\/lists\/(\w+)\/relationships\/profiles$/.exec(url.pathname);
    if (rel && method === "DELETE") {
      for (const { id } of body.data) lists.get(rel[1]!)!.members.delete(id);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/data-privacy-deletion-jobs") {
      const p = [...profiles.values()].find((x) => x.id === body.data.attributes.profile.data.id);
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
    return [...profiles.values()]
      .filter((p) => list?.members.has(p.id))
      .map((p) => p.email)
      .sort();
  };
  return { fetch, profiles, lists, calls, members };
}

test("B190 an audience synced to Klaviyo adds and removes members as they join and leave, and chosen traits update on the profile", async () => {
  const k = fakeKlaviyo();
  const s = await shop(
    h,
    {
      destinations: {
        klaviyo: {
          module: "klaviyo",
          connection: "klaviyo",
          settings: { traits: ["first_name", "plan"] },
          purposes: ["marketing"],
        },
      },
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
  // Only the traits the destination chose, with the name where an email's {{ first_name }} finds it.
  expect(k.profiles.get("jo@shop.example")).toMatchObject({ own: { first_name: "Jo" }, properties: { plan: "pro" } });
  expect((await s.audiences())[0].destinations[0]).toMatchObject({
    destination: "klaviyo",
    vendor: { status: "synced" },
    lastError: null,
  });

  // A changed trait goes out for that person only.
  await s.collect([person("jo", { plan: "max" }, ads)]);
  const imports = () => k.calls.filter((c) => c.path === "/api/profile-bulk-import-jobs");
  const before = imports().length;
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(
    imports()
      .slice(before)
      .flatMap((c) => c.body.data.attributes.profiles.data.map((p: any) => p.attributes.email)),
  ).toEqual(["jo@shop.example"]);
  expect(k.profiles.get("jo@shop.example")!.properties).toEqual({ plan: "max" });

  // Bo withdraws marketing and leaves the list. Their Klaviyo profile stays.
  await s.collect([person("bo", {}, consent("analytics"))]);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(k.members("Recent buyers")).toEqual(["jo@shop.example"]);
  expect(k.profiles.has("bo@shop.example")).toBe(true);

  // An erasure asks Klaviyo to delete Jo, and nothing of Jo is sent again.
  const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, {
    kind: "erase",
    type: "email",
    value: "jo@shop.example",
  });
  await runPrivacy({ ...(await s.deps()), now: () => new Date() });
  const report = (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report
    .destinations;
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
  const people = new Map<string, Record<string, unknown>>([
    ["jo@shop.example", {}],
    ["bo@shop.example", {}],
  ]);
  const segments = new Map<string, { name: string; ids: Set<string> }>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (new Headers(init?.headers).get("authorization") !== "Bearer sk_us_secret0123")
      return Response.json({ meta: { errors: ["unauthorized"] } }, { status: 401 });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.host === "api.customer.io" && url.pathname === "/v1/segments") {
      if (method === "GET")
        return Response.json({
          segments: [...segments].map(([id, x]) => ({ id: Number(id), name: x.name, type: "manual" })),
        });
      const id = String(segments.size + 1);
      segments.set(id, { name: body.segment.name, ids: new Set() });
      return Response.json({ segment: { id: Number(id) } });
    }
    expect(url.host).toBe("track.customer.io");
    const seg = /^\/api\/v1\/segments\/(\d+)\/(add|remove)_customers$/.exec(url.pathname);
    if (seg) {
      expect(url.searchParams.get("id_type")).toBe("email");
      for (const id of body.ids)
        if (seg[2] === "remove") segments.get(seg[1]!)!.ids.delete(id);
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
  return {
    fetch,
    people,
    members: () =>
      [...segments.values()]
        .filter((x) => x.name === "Recent buyers")
        .flatMap((x) => [...x.ids])
        .sort(),
  };
}

// Braze's /users/track and /users/delete as its docs describe them, keyed by email.
function fakeBraze(refuse = new Set<string>()): Tool {
  const people = new Map<string, Record<string, unknown>>([
    ["jo@shop.example", {}],
    ["bo@shop.example", {}],
    ...[...refuse].map((e): [string, Record<string, unknown>] => [e, {}]),
  ]);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://rest.fra-01.braze.eu");
    if (new Headers(init?.headers).get("authorization") !== "Bearer braze-key-0123456789abcdef")
      return Response.json({ message: "Invalid API key" }, { status: 401 });
    const body = JSON.parse(String(init!.body));
    if (url.pathname === "/users/track") {
      const errors: object[] = [];
      for (const [index, { email, _update_existing_only, ...attrs }] of body.attributes.entries()) {
        expect(_update_existing_only).toBe(true);
        if (refuse.has(email))
          errors.push({ type: "'email' is not a valid email address", input_array: "attributes", index });
        const p = people.get(email);
        if (!p || refuse.has(email)) continue;
        for (const [k, v] of Object.entries(attrs))
          if (v === null) delete p[k];
          else p[k] = v;
      }
      return Response.json(
        {
          message: "success",
          attributes_processed: body.attributes.length - errors.length,
          ...(errors.length && { errors }),
        },
        { status: 201 },
      );
    }
    if (url.pathname === "/users/delete") {
      for (const { email } of body.email_addresses ?? []) people.delete(email);
      return Response.json(
        { message: "success", deleted: (body.email_addresses ?? body.external_ids).length },
        { status: 201 },
      );
    }
    return Response.json({ message: `unexpected ${url.pathname}` }, { status: 404 });
  };
  return {
    fetch,
    people,
    members: () =>
      [...people]
        .filter(([, p]) => p.ol_recent_buyers === true)
        .map(([e]) => e)
        .sort(),
  };
}

// Brevo's contacts API as its docs describe it: lists in folders, updates and list adds that take
// existing contacts only.
function fakeBrevo(): Tool {
  const people = new Map<string, Record<string, unknown>>([
    ["jo@shop.example", {}],
    ["bo@shop.example", {}],
  ]);
  const lists = new Map<number, { name: string; emails: Set<string> }>();
  const folders: { id: number; name: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (new Headers(init?.headers).get("api-key") !== "xkeysib-0123456789abcdef")
      return Response.json({ code: "unauthorized", message: "Key not found" }, { status: 401 });
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.pathname.replace(/^\/v3/, "");
    const page = <T>(all: T[]) =>
      all.slice(
        Number(url.searchParams.get("offset")),
        Number(url.searchParams.get("offset")) + Number(url.searchParams.get("limit")),
      );
    if (path === "/contacts/lists" && method === "GET")
      return Response.json({ lists: page([...lists].map(([id, l]) => ({ id, name: l.name }))) });
    if (path === "/contacts/lists") {
      expect(folders.map((f) => f.id)).toContain(body.folderId);
      lists.set(lists.size + 1, { name: body.name, emails: new Set() });
      return Response.json({ id: lists.size }, { status: 201 });
    }
    if (path === "/contacts/folders" && method === "GET") return Response.json({ folders: page(folders) });
    if (path === "/contacts/folders") {
      folders.push({ id: folders.length + 7, name: body.name });
      return Response.json({ id: folders.at(-1)!.id }, { status: 201 });
    }
    const change = /^\/contacts\/lists\/(\d+)\/contacts\/(add|remove)$/.exec(path);
    if (change) {
      const list = lists.get(Number(change[1]))!;
      const known = body.emails.filter((e: string) => people.has(e));
      // As the real one does, though its docs don't say it.
      if (!known.some((e: string) => list.emails.has(e) !== (change[2] === "add")))
        return Response.json(
          {
            code: "invalid_parameter",
            message: `Contact already ${change[2] === "add" ? "in list" : "removed from list"} and/or does not exist`,
          },
          { status: 400 },
        );
      for (const e of known) change[2] === "add" ? list.emails.add(e) : list.emails.delete(e);
      return Response.json(
        { contacts: { success: known, failure: body.emails.filter((e: string) => !people.has(e)) } },
        { status: 201 },
      );
    }
    const contact = /^\/contacts\/([^/]+)$/.exec(path);
    if (contact) {
      expect(url.searchParams.get("identifierType")).toBe("email_id");
      const email = decodeURIComponent(contact[1]!);
      if (!people.has(email))
        return Response.json({ code: "document_not_found", message: "Contact does not exist" }, { status: 404 });
      if (method === "DELETE") {
        people.delete(email);
        for (const l of lists.values()) l.emails.delete(email);
      } else {
        expect(["attributes", "listIds"]).toEqual(expect.arrayContaining(Object.keys(body)));
        Object.assign(people.get(email)!, body.attributes ?? {});
        for (const id of body.listIds ?? []) lists.get(id)!.emails.add(email);
      }
      return new Response(null, { status: 204 });
    }
    return Response.json({ code: "not_found", message: `unexpected ${method} ${path}` }, { status: 404 });
  };
  return {
    fetch,
    people,
    members: () =>
      [...lists.values()]
        .filter((l) => l.name === "Recent buyers")
        .flatMap((l) => [...l.emails])
        .sort(),
  };
}

const tools = [
  {
    name: "Customer.io",
    module: "customerio",
    secrets: { apiKey: "sk_us_secret0123" },
    settings: { traits: ["first_name", "plan", "unsubscribed"] },
    as: { first_name: "first_name", plan: "plan" },
    reserved: "unsubscribed",
    erased: "requested",
    joins: "next day",
    fake: fakeCustomerio,
  },
  {
    name: "Braze",
    module: "braze",
    secrets: { apiKey: "braze-key-0123456789abcdef" },
    settings: { instance: "https://rest.fra-01.braze.eu", traits: ["first_name", "plan", "email_subscribe"] },
    as: { first_name: "first_name", plan: "plan" },
    reserved: "email_subscribe",
    erased: "requested",
    joins: "next day",
    fake: () => fakeBraze(),
  },
  {
    name: "Brevo",
    module: "brevo",
    secrets: { apiKey: "xkeysib-0123456789abcdef" },
    settings: { attributes: { first_name: "FIRSTNAME", plan: "PLAN" } },
    as: { first_name: "FIRSTNAME", plan: "PLAN" },
    erased: "confirmed",
    joins: "next sync",
    fake: fakeBrevo,
  },
];

test.each(tools)(
  "B190 an audience synced to $name adds and removes the people it already has, never makes one, and updates chosen traits",
  async (tool) => {
    const v = tool.fake();
    const s = await shop(
      h,
      {
        destinations: {
          tool: { module: tool.module, connection: "tool", settings: tool.settings, purposes: ["marketing"] },
        },
        audiences: { buyers: { name: "Recent buyers", rule: buyers, destinations: ["tool"] } },
      },
      { tool: { module: tool.module, secrets: tool.secrets } },
      v.fetch,
    );
    expect((await s.publish()).status).toBe(200);
    await s.collect([
      // A trait named like the tool's own subscription field never reaches it.
      person(
        "jo",
        { email: "jo@shop.example", first_name: "Jo", plan: "pro", ...(tool.reserved && { [tool.reserved]: "yes" }) },
        ads,
      ),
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
    expect(v.people.get("jo@shop.example")).toMatchObject({ [tool.as.first_name]: "Jo", [tool.as.plan]: "pro" });
    if (tool.reserved) expect(v.people.get("jo@shop.example")).not.toHaveProperty(tool.reserved);

    // Cy joins the tool by other means. Where the tool names who it did not take, Cy is tried at
    // the next sync. Otherwise the daily reconcile sends everyone again.
    v.people.set("cy@shop.example", {});
    s.clock.now += 20 * 60_000;
    await s.run();
    if (tool.joins === "next day") {
      expect(v.members()).toEqual(["bo@shop.example", "jo@shop.example"]);
      s.clock.now += 24 * 3_600_000;
      await s.run();
    }
    expect(v.members()).toEqual(["bo@shop.example", "cy@shop.example", "jo@shop.example"]);

    await s.collect([
      person("jo", { plan: "max" }, ads),
      person("bo", {}, consent("analytics")),
      person("cy", {}, consent("analytics")),
    ]);
    s.clock.now += 20 * 60_000;
    await s.run();
    expect(v.people.get("jo@shop.example")).toMatchObject({ [tool.as.plan]: "max" });
    expect(v.members()).toEqual(["jo@shop.example"]);
    expect(v.people.has("bo@shop.example")).toBe(true);

    const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, {
      kind: "erase",
      type: "email",
      value: "jo@shop.example",
    });
    await runPrivacy({ ...(await s.deps()), now: () => new Date() });
    const report = (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report
      .destinations;
    expect(report).toEqual([expect.objectContaining({ destination: "tool", status: tool.erased })]);
    expect(v.people.has("jo@shop.example")).toBe(false);
  },
);

test("B190 an audience synced to Mailchimp tags its members, adds a new person as transactional, and fills chosen merge fields", async () => {
  const api = "https://us21.api.mailchimp.com/3.0/lists/a1b2c3";
  const members = new Map<string, { status: string; merge_fields: Record<string, unknown> }>([
    ["jo@shop.example", { status: "subscribed", merge_fields: {} }],
  ]);
  const tags = new Map<string, { name: string; emails: Set<string> }>();
  const md5 = (e: string) => createHash("md5").update(e).digest("hex");
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer 0123456789abcdef0123456789abcdef-us21");
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = new URL(url).pathname;
    if (url.startsWith(`${api}/tag-search`)) {
      const name = new URL(url).searchParams.get("name")!;
      return Response.json({
        tags: [...tags].filter(([, t]) => t.name.startsWith(name)).map(([id, t]) => ({ id: Number(id), name: t.name })),
      });
    }
    if (url === `${api}/segments`) {
      expect(body.static_segment).toEqual([]);
      tags.set(String(tags.size + 1), { name: body.name, emails: new Set() });
      return Response.json({ id: tags.size });
    }
    const tag = /\/segments\/(\d+)$/.exec(path);
    if (tag) {
      for (const e of body.members_to_add ?? []) if (members.has(e)) tags.get(tag[1]!)!.emails.add(e);
      for (const e of body.members_to_remove ?? []) tags.get(tag[1]!)!.emails.delete(e);
      return Response.json({ total_added: 0, total_removed: 0, errors: [] });
    }
    const member = /\/members\/([0-9a-f]{32})(\/actions\/delete-permanent)?$/.exec(path);
    if (member) {
      const email = [...members.keys(), body?.email_address].find((e) => e && md5(e) === member[1]);
      if (member[2]) {
        if (!email || !members.has(email))
          return Response.json({ title: "Resource Not Found", status: 404 }, { status: 404 });
        members.delete(email);
        for (const t of tags.values()) t.emails.delete(email);
        return new Response(null, { status: 204 });
      }
      expect(method).toBe("PUT");
      expect(body).not.toHaveProperty("status");
      // An address deleted permanently cannot come back (Mailchimp's delete-permanent page).
      if (body.email_address === "zed@shop.example")
        return Response.json(
          {
            title: "Forgotten Email Not Subscribed",
            status: 400,
            detail: "zed@shop.example was permanently deleted and cannot be re-imported.",
          },
          { status: 400 },
        );
      const m = members.get(body.email_address) ?? { status: body.status_if_new, merge_fields: {} };
      Object.assign(m.merge_fields, body.merge_fields ?? {});
      members.set(body.email_address, m);
      return Response.json({ email_address: body.email_address, status: m.status });
    }
    return Response.json({ title: `unexpected ${method} ${path}`, status: 404 }, { status: 404 });
  };
  const s = await shop(
    h,
    {
      destinations: {
        mc: {
          module: "mailchimp",
          connection: "mc",
          settings: { audienceId: "a1b2c3", mergeFields: { first_name: "FNAME", orders: "ORDERS" } },
          purposes: ["marketing"],
        },
      },
      audiences: { buyers: { name: "Recent buyers", rule: buyers, destinations: ["mc"] } },
    },
    { mc: { module: "mailchimp", secrets: { apiKey: "0123456789abcdef0123456789abcdef-us21" } } },
    fetch,
  );
  expect((await s.publish()).status).toBe(200);
  await s.collect([
    person("jo", { email: "jo@shop.example", first_name: "Jo", orders: 3 }, ads),
    ...s.shopper("jo", null, ads, [2]),
    person("cy", { email: "cy@shop.example", first_name: "Cy" }, ads),
    ...s.shopper("cy", null, ads, [2]),
    person("zed", { email: "zed@shop.example" }, ads),
    ...s.shopper("zed", null, ads, [2]),
  ]);
  await s.run();
  expect((await s.audiences())[0].destinations[0]).toMatchObject({
    vendor: { detail: { skipped: 1 } },
    lastError: null,
  });
  const tagged = () => [...[...tags.values()].find((t) => t.name === "Recent buyers")!.emails].sort();
  expect(tagged()).toEqual(["cy@shop.example", "jo@shop.example"]);
  // Jo keeps the subscription Mailchimp had. Cy is new, and not marketed to.
  expect(members.get("jo@shop.example")).toEqual({ status: "subscribed", merge_fields: { FNAME: "Jo", ORDERS: 3 } });
  expect(members.get("cy@shop.example")).toEqual({ status: "transactional", merge_fields: { FNAME: "Cy" } });

  await s.collect([person("cy", {}, consent("analytics"))]);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(tagged()).toEqual(["jo@shop.example"]);

  const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, {
    kind: "erase",
    type: "email",
    value: "jo@shop.example",
  });
  await runPrivacy({ ...(await s.deps()), now: () => new Date() });
  expect(
    (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report.destinations,
  ).toEqual([expect.objectContaining({ destination: "mc", status: "confirmed" })]);
  expect(members.has("jo@shop.example")).toBe(false);
});

test("B190 an audience synced to Dittofeed sets a trait per audience on the same user id, with chosen traits but never an address", async () => {
  const users = new Map<string, Record<string, unknown>>();
  const ids = new Set<string>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://dittofeed.shop.example");
    const auth = new Headers(init?.headers).get("authorization");
    const body = JSON.parse(String(init!.body));
    if (url.pathname === "/api/public/apps/batch") {
      expect(auth).toBe("Basic c2VjcmV0SWQ6c2VjcmV0");
      for (const e of body.batch) {
        expect(ids.has(e.messageId)).toBe(false);
        ids.add(e.messageId);
        users.set(e.userId, { ...users.get(e.userId), ...e.traits });
      }
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/api/admin/users/" && init?.method === "DELETE") {
      expect(auth).toBe(`Bearer ${"ab".repeat(32)}`);
      expect(body.workspaceId).toBe("0b9e7c4e-5a3c-4c55-9d7e-2f1c2d3e4f50");
      for (const id of body.userIds) users.delete(id);
      return new Response(null, { status: 204 });
    }
    return Response.json({ message: `unexpected ${url.pathname}` }, { status: 404 });
  };
  const s = await shop(
    h,
    {
      destinations: {
        df: {
          module: "dittofeed",
          connection: "df",
          settings: {
            host: "https://dittofeed.shop.example/",
            workspaceId: "0b9e7c4e-5a3c-4c55-9d7e-2f1c2d3e4f50",
            traits: ["first_name", "email"],
          },
          purposes: ["marketing"],
        },
      },
      audiences: { buyers: { name: "Recent buyers", rule: buyers, destinations: ["df"] } },
    },
    { df: { module: "dittofeed", secrets: { writeKey: "Basic c2VjcmV0SWQ6c2VjcmV0", adminKey: "ab".repeat(32) } } },
    fetch,
  );
  expect((await s.publish()).status).toBe(200);
  await s.collect([
    person("jo", { email: "jo@shop.example", first_name: "Jo" }, ads),
    ...s.shopper("jo", null, ads, [2]),
    person("bo", { email: "bo@shop.example", first_name: "Bo" }, ads),
    ...s.shopper("bo", null, ads, [2]),
  ]);
  await s.run();
  expect(users.get("u-jo")).toEqual({ first_name: "Jo", ol_recent_buyers: true });
  expect(users.get("u-bo")).toEqual({ first_name: "Bo", ol_recent_buyers: true });

  await s.collect([person("bo", {}, consent("analytics"))]);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(users.get("u-bo")).toEqual({ first_name: "Bo", ol_recent_buyers: false });

  const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, {
    kind: "erase",
    type: "email",
    value: "jo@shop.example",
  });
  await runPrivacy({ ...(await s.deps()), now: () => new Date() });
  expect(
    (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report.destinations,
  ).toEqual([expect.objectContaining({ destination: "df", status: "confirmed" })]);
  expect(users.has("u-jo")).toBe(false);
});

test("B190 a person Braze refuses is left out and tried again, and the rest of the audience still syncs", async () => {
  const v = fakeBraze(new Set(["zed@shop.example"]));
  let tries = 0;
  const counted: typeof fetch = async (input, init) => {
    if (String(init?.body).includes("zed@shop.example")) tries++;
    return v.fetch(input, init);
  };
  const s = await shop(
    h,
    {
      destinations: {
        braze: {
          module: "braze",
          connection: "braze",
          settings: { instance: "https://rest.fra-01.braze.eu" },
          purposes: ["marketing"],
        },
      },
      audiences: { buyers: { name: "Recent buyers", rule: buyers, destinations: ["braze"] } },
    },
    { braze: { module: "braze", secrets: { apiKey: "braze-key-0123456789abcdef" } } },
    counted,
  );
  expect((await s.publish()).status).toBe(200);
  await s.collect([
    person("jo", { email: "jo@shop.example" }, ads),
    ...s.shopper("jo", null, ads, [2]),
    person("zed", { email: "zed@shop.example" }, ads),
    ...s.shopper("zed", null, ads, [2]),
  ]);
  await s.run();
  expect(v.members()).toEqual(["jo@shop.example"]);
  expect((await s.audiences())[0].destinations[0]).toMatchObject({
    vendor: { status: "synced", detail: { skipped: 1 } },
    lastError: null,
  });
  // Tried again at the next sync, not only at the daily reconcile.
  expect(tries).toBe(1);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(tries).toBe(2);
  expect((await s.audiences())[0].destinations[0]).toMatchObject({
    vendor: { detail: { skipped: 1 } },
    lastError: null,
  });
});

test("B370 a Brevo list goes on syncing, day after day, when most of it is there already", async () => {
  const v = fakeBrevo();
  v.people.set("cy@shop.example", {});
  const s = await shop(
    h,
    {
      destinations: { tool: { module: "brevo", connection: "tool", settings: {}, purposes: ["marketing"] } },
      audiences: { buyers: { name: "Recent buyers", rule: buyers, destinations: ["tool"] } },
    },
    { tool: { module: "brevo", secrets: { apiKey: "xkeysib-0123456789abcdef" } } },
    v.fetch,
  );
  expect((await s.publish()).status).toBe(200);
  const error = async () => (await s.audiences())[0].destinations[0].lastError;
  // Di isn't in Brevo, and is tried again each time.
  await s.collect([...s.shopper("jo", "jo@shop.example", ads, [2]), ...s.shopper("di", "di@shop.example", ads, [2])]);
  await s.run();
  s.clock.now += 20 * 60_000;
  await s.run();
  expect([v.members(), await error()]).toEqual([["jo@shop.example"], null]);
  // A day later everyone is sent again, and someone new still gets there.
  s.clock.now += 25 * 3_600_000;
  await s.run();
  expect(await error()).toBeNull();
  await s.collect(s.shopper("cy", "cy@shop.example", ads, [1]));
  s.clock.now += 20 * 60_000;
  await s.run();
  expect([v.members(), await error()]).toEqual([["cy@shop.example", "jo@shop.example"], null]);
});
