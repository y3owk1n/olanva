import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { asSystem } from "@fluxwren/db";
import { deliverDue } from "@fluxwren/worker";
import { harness } from "./harness.js";
import { ads, shop } from "./shop.js";

vi.setConfig({ testTimeout: 30_000 });

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => {
  await h.close();
});

// What a tool received: who by, the event's name, the key it dedupes by, and its properties.
type Seen = { by: string; name: string; key?: string; props: Record<string, unknown> };
// Each fake knows Jo before the test, by email and user id, and can message Jo. Where a tool's
// docs do not say what an event for a stranger does, the fake assumes the worst: it makes the
// person, with whatever address the request named.
type Fake = { fetch: typeof fetch; seen: Seen[]; messageable: () => string[] };
const json = (init?: RequestInit) => (init?.body ? JSON.parse(String(init.body)) : undefined);

// prd/research/engagement-klaviyo-customerio-braze.md, section 5 of each.
function klaviyo(): Fake & { lose: () => void } {
  const profiles = [{ email: "jo@shop.example", external_id: "u-jo", consent: true }] as { email?: string; external_id?: string; phone_number?: string; consent: boolean }[];
  const seen: Seen[] = [];
  const keys = new Set<string>();
  let lose = false;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    expect(new URL(String(input)).pathname).toBe("/api/events");
    expect(new Headers(init?.headers).get("authorization")).toBe("Klaviyo-API-Key pk_0123456789abcdefghij0123456789");
    const a = json(init).data.attributes;
    const who = a.profile.data.attributes;
    let p = profiles.find((x) => (who.email && x.email === who.email) || (who.external_id && x.external_id === who.external_id));
    // An event makes a profile Klaviyo lacks, with no consent.
    if (!p) profiles.push((p = { ...who, consent: false }));
    const name = a.metric.data.attributes.name;
    const key = `${p.email ?? p.external_id}\n${name}\n${a.unique_id}`;
    if (!keys.has(key)) seen.push({ by: who.email ?? who.external_id, name, key: a.unique_id, props: a.properties });
    keys.add(key);
    if (lose) {
      lose = false;
      return new Response("upstream timed out", { status: 504 });
    }
    return new Response(null, { status: 202 });
  };
  return { fetch, seen, messageable: () => profiles.filter((p) => p.consent && p.email).map((p) => p.email!), lose: () => void (lose = true) };
}

function customerio(): Fake {
  const people = [{ id: "u-jo", email: "jo@shop.example" }] as { id: string; email?: string }[];
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.host).toBe("track.customer.io");
    const id = decodeURIComponent(/^\/api\/v1\/customers\/([^/]+)\/events$/.exec(url.pathname)![1]!);
    const b = json(init);
    expect(b.timestamp).toBeTypeOf("number");
    // Undocumented, so assumed: an event makes the person, by what the path names.
    if (!people.some((p) => p.id === id || p.email === id)) people.push(id.includes("@") ? { id, email: id } : { id });
    seen.push({ by: id, name: b.name, key: b.id, props: b.data });
    return Response.json({});
  };
  return { fetch, seen, messageable: () => people.filter((p) => p.email).map((p) => p.email!) };
}

function braze(): Fake {
  const users = [{ external_id: "u-jo", email: "jo@shop.example" }] as { external_id?: string; email?: string }[];
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    expect(String(input)).toBe("https://rest.fra-01.braze.eu/users/track");
    for (const e of json(init).events) {
      const u = users.find((x) => (e.external_id && x.external_id === e.external_id) || (e.email && x.email === e.email));
      // Update-only mode leaves a stranger alone. Without it Braze makes the user (B14).
      if (!u && e._update_existing_only === true) continue;
      if (!u) users.push(e.external_id ? { external_id: e.external_id } : { email: e.email });
      seen.push({ by: e.external_id ?? e.email, name: e.name, props: e.properties });
    }
    return Response.json({ message: "success" }, { status: 201 });
  };
  return { fetch, seen, messageable: () => users.filter((u) => u.email).map((u) => u.email!) };
}

const md5 = (e: string) => createHash("md5").update(e).digest("hex");
function mailchimp(): Fake {
  const members = new Map([[md5("jo@shop.example"), "jo@shop.example"]]);
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const m = /^\/3\.0\/lists\/a1b2c3\/members\/(\w+)\/events$/.exec(new URL(String(input)).pathname)!;
    const email = members.get(m[1]!);
    if (!email) return Response.json({ title: "Resource Not Found", status: 404 }, { status: 404 });
    const b = json(init);
    expect(b.name).toMatch(/^[a-z0-9_-]{2,30}$/);
    seen.push({ by: email, name: b.name, props: b.properties });
    return new Response(null, { status: 204 });
  };
  return { fetch, seen, messageable: () => [...members.values()] };
}

function brevo(): Fake {
  const contacts = new Set(["jo@shop.example"]);
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const contact = /^\/v3\/contacts\/([^/]+)$/.exec(url.pathname);
    if (contact) return contacts.has(decodeURIComponent(contact[1]!)) ? Response.json({ email: decodeURIComponent(contact[1]!) }) : Response.json({ code: "document_not_found", message: "Contact does not exist" }, { status: 404 });
    expect(url.pathname).toBe("/v3/events");
    const b = json(init);
    // Undocumented, so assumed: an event makes the contact.
    contacts.add(b.identifiers.email_id);
    seen.push({ by: b.identifiers.email_id, name: b.event_name, props: b.event_properties });
    return new Response(null, { status: 204 });
  };
  return { fetch, seen, messageable: () => [...contacts] };
}

function dittofeed(): Fake {
  const users = new Map<string, Record<string, unknown>>([["u-jo", { email: "jo@shop.example" }]]);
  const seen: Seen[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    expect(String(input)).toBe("https://dittofeed.shop.example/api/public/apps/track");
    const b = json(init);
    expect(b.messageId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    if (!users.has(b.userId)) users.set(b.userId, {});
    seen.push({ by: b.userId, name: b.event, key: b.messageId, props: b.properties });
    return new Response(null, { status: 204 });
  };
  return { fetch, seen, messageable: () => [...users.values()].map((u) => u["email"] as string | undefined).filter((e): e is string => !!e) };
}

const tools = [
  { name: "Klaviyo", module: "klaviyo", settings: {}, secrets: { apiKey: "pk_0123456789abcdefghij0123456789" }, fake: klaviyo, by: "jo@shop.example", as: "Order Completed", key: "jo-order", cy: "sent", di: "sent", anon: "no email, phone or user id to find the person in Klaviyo by" },
  { name: "Customer.io", module: "customerio", settings: {}, secrets: { apiKey: "sk_us_secret0123" }, fake: customerio, by: "u-jo", as: "Order Completed", key: /^[0-9A-HJKMNP-TV-Z]{26}$/, cy: "sent", di: "skipped: no user id. Customer.io gets events by the id people have there", anon: "no user id. Customer.io gets events by the id people have there" },
  { name: "Braze", module: "braze", settings: { instance: "https://rest.fra-01.braze.eu" }, secrets: { apiKey: "braze-key-0123456789abcdef" }, fake: braze, by: "u-jo", as: "Order Completed", cy: "sent", di: "sent", anon: "no user id or email to find the person in Braze by" },
  { name: "Mailchimp", module: "mailchimp", settings: { audienceId: "a1b2c3" }, secrets: { apiKey: "0123456789abcdef0123456789abcdef-us21" }, fake: mailchimp, by: "jo@shop.example", as: "order_completed", cy: "skipped: not in the Mailchimp audience", di: "skipped: not in the Mailchimp audience", anon: "no email to find the person in Mailchimp by" },
  { name: "Brevo", module: "brevo", settings: {}, secrets: { apiKey: "xkeysib-0123456789abcdef" }, fake: brevo, by: "jo@shop.example", as: "order_completed", cy: "skipped: not a Brevo contact", di: "skipped: not a Brevo contact", anon: "no email to find the person in Brevo by" },
  {
    name: "Dittofeed",
    module: "dittofeed",
    settings: { host: "https://dittofeed.shop.example/", workspaceId: "0b9e7c4e-5a3c-4c55-9d7e-2f1c2d3e4f50" },
    secrets: { writeKey: "Basic c2VjcmV0SWQ6c2VjcmV0", adminKey: "ab".repeat(32) },
    fake: dittofeed,
    by: "u-jo",
    as: "Order Completed",
    cy: "sent",
    di: "skipped: no user id. Dittofeed knows people by user id",
    anon: "no user id. Dittofeed knows people by user id",
  },
];

async function setup(tool: (typeof tools)[number], fake: Fake) {
  const s = await shop(
    h,
    {
      destinations: {
        tool: { module: tool.module, connection: "tool", settings: tool.settings, purposes: ["marketing"], events: { "Order Completed": {} } },
        // Names no events, so it gets none.
        quiet: { module: tool.module, connection: "tool", settings: tool.settings, purposes: ["marketing"] },
      },
    },
    { tool: { module: tool.module, secrets: tool.secrets } },
    fake.fetch,
  );
  expect((await s.publish()).status).toBe(200);
  const deliver = async () => {
    while ((await deliverDue(await s.deps())) > 0);
  };
  const outcomes = async () =>
    (await asSystem(h.t.db, (tx) => tx.execute<{ event_id: string; status: string; skip_reason: string | null }>(sql`select event_id, status, skip_reason from deliveries where workspace_id = ${s.ws} and destination = 'tool' order by id`))).rows.map((r) => [
      r.event_id,
      r.status === "skipped" ? `skipped: ${r.skip_reason}` : r.status,
    ]);
  return { ...s, deliver, outcomes };
}

test.each(tools)("B213 an event chosen for $name reaches the person there as its own event, never makes anyone it can message, and says why one could not go", async (tool) => {
  const fake = tool.fake();
  const s = await setup(tool, fake);
  // Jo is known to the tool. The order names Jo only by user id, so the email is the profile's.
  await s.collect([
    { type: "identify", messageId: "jo-id", userId: "u-jo", traits: { email: "jo@shop.example" }, context: ads },
    { type: "track", event: "Order Completed", messageId: "jo-order", userId: "u-jo", properties: { total: 20, currency: "EUR" }, context: ads },
    // Not chosen for the tool.
    { type: "track", event: "Product Viewed", messageId: "jo-view", userId: "u-jo", properties: { sku: "A1" }, context: ads },
    // Cy is a stranger to the tool.
    { type: "identify", messageId: "cy-id", userId: "u-cy", traits: { email: "cy@shop.example" }, context: ads },
    { type: "track", event: "Order Completed", messageId: "cy-order", userId: "u-cy", properties: { total: 5 }, context: ads },
    // Di checks out as a guest, known only by email, whom a tool making people could message.
    { type: "track", event: "Order Completed", messageId: "di-order", anonymousId: "a-di", properties: { total: 7 }, context: { ...ads, traits: { email: "di@shop.example" } } },
    // A visitor nobody knows.
    { type: "track", event: "Order Completed", messageId: "anon-order", anonymousId: "a-1", properties: { total: 9 }, context: ads },
  ]);
  await s.deliver();

  const jo = fake.seen.find((x) => x.by === tool.by && x.name === tool.as);
  expect(jo).toBeDefined();
  expect(jo!.props).toMatchObject(tool.module === "mailchimp" ? { total: "20", currency: "EUR" } : { total: 20, currency: "EUR" });
  if (typeof tool.key === "string") expect(jo!.key).toBe(tool.key);
  else if (tool.key) expect(jo!.key).toMatch(tool.key);
  expect(fake.seen.some((x) => /product/i.test(x.name))).toBe(false);
  expect(fake.messageable()).toEqual(["jo@shop.example"]);
  expect(await s.outcomes()).toEqual([
    ["jo-order", "sent"],
    ["cy-order", tool.cy],
    ["di-order", tool.di],
    ["anon-order", `skipped: ${tool.anon}`],
  ]);
  const quiet = await asSystem(h.t.db, (tx) => tx.execute(sql`select 1 from deliveries where workspace_id = ${s.ws} and destination = 'quiet'`));
  expect(quiet.rows).toEqual([]);
});

test("B213 Customer.io gets no event by a user id that is an email, which it could make a person to email from", async () => {
  const fake = customerio();
  const s = await setup(tools.find((t) => t.module === "customerio")!, fake);
  await s.collect([{ type: "track", event: "Order Completed", messageId: "em-order", userId: "em@shop.example", properties: { total: 3 }, context: ads }]);
  await s.deliver();
  expect(await s.outcomes()).toEqual([["em-order", "skipped: the user id is an email, which Customer.io could make a new person from"]]);
  expect(fake.messageable()).toEqual(["jo@shop.example"]);
});

test("B213 an event Klaviyo took but whose answer was lost is sent again with the same event id, and Klaviyo keeps one", async () => {
  const fake = klaviyo();
  const s = await setup(tools[0]!, fake);
  fake.lose();
  await s.collect([
    { type: "identify", messageId: "jo-id", userId: "u-jo", traits: { email: "jo@shop.example" }, context: ads },
    { type: "track", event: "Order Completed", messageId: "jo-order", userId: "u-jo", properties: { total: 20 }, context: ads },
  ]);
  await s.deliver();
  expect(await s.outcomes()).toEqual([["jo-order", "retrying"]]);
  s.clock.now += 3_600_000;
  await s.deliver();
  expect(await s.outcomes()).toEqual([["jo-order", "sent"]]);
  expect(fake.seen.map((x) => x.key)).toEqual(["jo-order"]);
});
