import { adCosts, asSystem, events, fxRates, identifiers, pageTests, profiles, sources } from "@olanva/db";
import { channelOf, verdict, workOut } from "@olanva/insights";
import { seedSource } from "@olanva/testkit";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { createIngest } from "@olanva/ingest";
import { route } from "@olanva/config";
import { catalogue } from "@olanva/catalogue";
import {
  checkAlerts,
  pullSources,
  routeBatch,
  runPrivacy,
  sendMarks,
  sendSummaries,
  VersionCache,
} from "@olanva/worker";
import { afterAll, beforeAll, expect, test } from "vitest";
import { harness } from "./harness.js";
import { ads, DAY, shop } from "./shop.js";

let h: Awaited<ReturnType<typeof harness>>;
// Noon tomorrow, so days fall the same whenever this runs and all that is collected is past.
const now = Math.floor(Date.now() / DAY) * DAY + 1.5 * DAY;
// Moved ahead by a test that waits for something, and put back.
let skew = 0;
beforeAll(async () => {
  h = await harness(() => new Date(now + skew));
});
afterAll(() => h.close());

// A shop and a way to send a visit: its events at a time, from a visitor who came some way.
async function setup() {
  const s = await shop(h, { destinations: {} }, {});
  expect((await s.publish({ plan: { "*": { unplanned: "allow" } } })).status).toBe(200);
  let n = 0;
  const visit = async (
    who: string,
    daysAgo: number,
    from: { campaign?: object; referrer?: string; url?: string; more?: object },
    did: { event: string; properties?: object; id?: string }[] = [],
  ) => {
    const context = {
      ...ads,
      ...(from.campaign && { campaign: from.campaign }),
      page: { url: from.url ?? "https://shop.example/", referrer: from.referrer ?? "" },
      ...from.more,
    };
    const base = { anonymousId: who, context };
    const batch = [
      { type: "page", messageId: `m${++n}`, ...base },
      ...did.map((e) => ({
        type: "track",
        event: e.event,
        messageId: e.id ?? `m${++n}`,
        properties: e.properties ?? {},
        ...base,
      })),
    ];
    await s.collect(batch);
    // A past visit, by someone who allowed an id.
    for (const [i, e] of batch.entries())
      await asSystem(h.t.db, (tx) =>
        tx
          .update(events)
          .set({ receivedAt: new Date(now - daysAgo * DAY + i * 1000), ephemeral: false })
          .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, e.messageId))),
      );
    // Moved in time, so its visit is too.
    await workOut(h.t.db, s.ws);
  };
  const performance = async (q = "days=7") => (await s.mia.get(`${s.path}/performance?${q}`)).body;
  const journeys = async (q = "days=7") => (await s.mia.get(`${s.path}/journeys?${q}`)).body;
  return { ...s, visit, performance, journeys };
}
const order = (value: number, id: string, more: object = {}) => ({
  event: "Order Completed",
  id,
  properties: {
    order_id: id,
    value,
    currency: "USD",
    products: [{ product_id: "fig", name: "Fig", price: value, quantity: 1 }],
    ...more,
  },
});

test("B246 performance counts each order once, keeps other currencies apart, and compares only when events go back that far", async () => {
  const s = await setup();
  await s.visit("a", 1, {}, [order(70, "o1"), order(30, "o2")]);
  await s.visit("b", 2, {});
  await s.visit("c", 2, {}, [order(50, "o3", { currency: "EUR" })]);
  const first = await s.performance();
  expect(first.totals).toMatchObject({ sales: 100, orders: 3, visitors: 3, buyers: 2 });
  expect(first).toMatchObject({
    currency: "USD",
    paid: [
      { currency: "USD", orders: 2, amount: 100, value: 100 },
      { currency: "EUR", orders: 1, amount: 50, value: null },
    ],
    previous: null,
  });
  expect(first.series).toHaveLength(7);
  expect(first.series.reduce((x: number, d: { sales: number }) => x + d.sales, 0)).toBe(100);
  expect(first.products[0]).toEqual({ id: "fig", name: "Fig", units: 3, sales: 100 });

  // The server's copy of an order the page already sent is the same order (D8).
  const backend = await seedSource(h.t.db, "server", [], s.ws, "backend");
  await asSystem(h.t.db, async (tx) => {
    const [page] = await tx
      .select()
      .from(events)
      .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, "o1")));
    const { id: _, ...copy } = page!;
    await tx.insert(events).values({ ...copy, sourceId: backend.sourceId, anonymousId: null });
  });
  expect((await s.performance()).totals).toMatchObject({ sales: 100, orders: 3 });

  // Two weeks of events, so the week before can be compared.
  await s.visit("a", 13.2, {});
  await s.visit("d", 9, {}, [order(40, "o4")]);
  expect((await s.performance()).previous).toMatchObject({ sales: 40, orders: 1, visitors: 2, buyers: 1 });
  expect((await s.mia.get(`${s.path}/performance?days=400`)).status).toBe(400);
  expect((await s.mia.get(`${s.path}/performance?tz=Mars/Base`)).status).toBe(400);
});

test("B247 someone who comes back by an ad minutes after leaving is a new visit, credited to the ad, and moving through the site is not", async () => {
  const s = await setup();
  const minutes = (n: number) => 1 + n / 1440;
  const ad = { campaign: { source: "google", medium: "cpc", name: "boots" } };
  // Looked around, left, and an ad won them back.
  await s.visit("a", minutes(20), {});
  await s.visit("a", minutes(12), ad, [order(80, "r1")]);
  // The same campaign on every page after it is the one visit, though only the first has the click id.
  await s.visit("b", minutes(20), { ...ad, url: "https://shop.example/?gclid=1" });
  await s.visit("b", minutes(15), ad);
  await s.visit("b", minutes(10), {}, [order(20, "r2")]);
  // The newsletter last week, then on their own today, then the newsletter again.
  const mail = { campaign: { source: "newsletter", medium: "email", name: "weekly" } };
  await s.visit("c", 6, mail);
  await s.visit("c", minutes(20), {});
  await s.visit("c", minutes(10), mail, [order(5, "r3")]);
  const p = await s.performance();
  expect(p.campaigns.map((x: any) => [x.campaign, x.orders, x.sales])).toEqual([
    ["boots", 2, 100],
    ["weekly", 1, 5],
  ]);
  // How many visits each took, a and c by coming back.
  const took = (await s.journeys()).took.map((t: any) => t.people);
  expect(took).toEqual([1, 1, 1, 0, 0]);
  const [who] = (await s.mia.get(`${s.path}/events?name=Order%20Completed&q=a`)).body.events;
  const id = (await s.mia.get(`${s.path}/events/${who.eventId}`)).body.copies[0].profileId;
  if (id)
    expect((await s.mia.get(`${s.path}/profiles/${id}/story`)).body.visits.map((v: any) => v.channel)).toEqual([
      "Paid search",
      "Direct",
    ]);
});

test("B247 a sale belongs to the last visit before it that was not direct, or the first, and one with no visit is not known", async () => {
  const s = await setup();
  await s.visit("a", 6, { url: "https://shop.example/?gclid=x1" });
  await s.visit("a", 4, { campaign: { source: "newsletter", medium: "email", name: "weekly" } });
  await s.visit("a", 1, {}, [order(100, "p1")]);
  // Tags left in the address count the same.
  await s.visit("c", 2, { url: "https://shop.example/?utm_source=bing&utm_medium=cpc&utm_campaign=big+sale" }, [
    order(7, "p4"),
  ]);
  // Coming back from the shop's own pages is not a channel.
  await s.visit("b", 1, { referrer: "https://www.shop.example/cart" }, [order(10, "p2")]);
  // A backend order from someone never seen on the site.
  await s.collect([
    {
      type: "track",
      event: "Order Completed",
      messageId: "p3",
      userId: "ghost",
      properties: { value: 5, currency: "USD" },
      context: ads,
    },
  ]);
  const backend = await seedSource(h.t.db, "server", [], s.ws, "backend");
  await asSystem(h.t.db, (tx) =>
    tx
      .update(events)
      .set({ sourceId: backend.sourceId })
      .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, "p3"))),
  );
  await workOut(h.t.db, s.ws);
  const by = async (q: string) =>
    Object.fromEntries(
      (await s.performance(q)).channels.map((c: { channel: string; sales: number }) => [c.channel, c.sales]),
    );
  expect(await by("days=7")).toMatchObject({ Email: 100, Direct: 10, "Not known": 5, "Paid search": 7 });
  expect(await by("days=7&model=first")).toMatchObject({ "Paid search": 107, Direct: 10, "Not known": 5, Email: 0 });
  expect((await s.performance()).campaigns[0]).toMatchObject({
    campaign: "weekly",
    channel: "Email",
    orders: 1,
    sales: 100,
  });
  expect((await s.performance()).campaigns[1]).toMatchObject({
    campaign: "big sale",
    channel: "Paid search",
    sales: 7,
  });
});

test("B247 a visit's channel is named from its campaign, its ad click, or where it came from", () => {
  const t = (x: object) => channelOf({ source: null, medium: null, host: null, click: null, ...x });
  expect(t({ source: "google", medium: "cpc" })).toBe("Paid search");
  expect(t({ source: "facebook", medium: "paid_social" })).toBe("Paid social");
  expect(t({ source: "instagram", medium: "social" })).toBe("Social");
  expect(t({ source: "klaviyo", medium: "email" })).toBe("Email");
  expect(t({ click: "fbclid", host: "l.facebook.com" })).toBe("Social");
  expect(t({ host: "google.com" })).toBe("Search");
  expect(t({ host: "chatgpt.com" })).toBe("AI assistants");
  expect(t({ host: "blog.example" })).toBe("Other sites");
  expect(t({})).toBe("Direct");
});

test("B248 journeys count how far each visitor got by the channel that brought them, over the steps a marketer picks", async () => {
  const s = await setup();
  const mail = { campaign: { source: "newsletter", medium: "email" } };
  await s.visit("a", 3, mail, [{ event: "Product Viewed" }, { event: "Product Added" }]);
  await s.visit("a", 1, {}, [{ event: "Checkout Started" }, order(20, "q1")]);
  await s.visit("b", 2, {}, [{ event: "Product Viewed" }]);
  await s.visit("c", 2, {});
  const j = await s.journeys();
  expect(j.steps).toEqual(["Product Viewed", "Product Added", "Checkout Started", "Order Completed"]);
  expect(j.reached).toEqual([3, 2, 1, 1, 1]);
  expect(j.channels).toEqual([
    { channel: "Direct", reached: [2, 1, 0, 0, 0] },
    { channel: "Email", reached: [1, 1, 1, 1, 1] },
  ]);
  // They bought on their second visit, two days after the first.
  expect(j.took[1]).toMatchObject({ visit: 2, people: 1 });
  expect(j.took[1].days).toBeCloseTo(2, 2);
  expect((await s.journeys("days=7&step=Product%20Viewed&step=Order%20Completed")).reached).toEqual([3, 2, 1]);
});

test("B249 a person's story is their visits, newest first, with how they came and what they bought", async () => {
  const s = await setup();
  await s.collect([
    { type: "identify", messageId: "id1", userId: "u-9", traits: { email: "ann@shop.example" }, context: ads },
  ]);
  const place = async (id: string, minutesAgo: number, body: object) => {
    await s.collect([
      { messageId: id, userId: "u-9", ...body, context: { ...ads, ...(body as { context?: object }).context } },
    ]);
    await asSystem(h.t.db, (tx) =>
      tx
        .update(events)
        .set({ receivedAt: new Date(now - minutesAgo * 60_000) })
        .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, id))),
    );
    await workOut(h.t.db, s.ws);
  };
  await place("y1", 3000, {
    type: "page",
    properties: { title: "Pricing" },
    context: { campaign: { source: "linkedin", medium: "paid_social", name: "q4" } },
  });
  await place("y2", 2999, {
    type: "track",
    event: "Product Viewed",
    properties: { product_id: "fig", name: "Fiddle fig" },
  });
  await place("y3", 60, {
    type: "track",
    event: "Order Completed",
    properties: { value: 65, currency: "USD", products: [{ product_id: "fig" }] },
  });
  const { profile } = (await s.mia.get(`${s.path}/profiles?user_id=u-9`)).body;
  const { visits } = (await s.mia.get(`${s.path}/profiles/${profile.id}/story`)).body;
  const past = visits.filter((x: { did: { eventId: string }[] }) => x.did.some((d) => d.eventId.startsWith("y")));
  expect(past).toMatchObject([
    {
      channel: "Direct",
      did: [{ name: "Order Completed", value: 65, currency: "USD", products: [{ id: "fig", name: "Fiddle fig" }] }],
    },
    { channel: "Paid social", campaign: "q4", did: [{ page: "Pricing" }, { name: "Product Viewed" }] },
  ]);
  expect((await s.mia.get(`${s.path}/profiles/00000000-0000-0000-0000-000000000000/story`)).status).toBe(404);
});

test("B251 B252 a deal won in the CRM belongs to the ad that brought the lead weeks before, and to their company", async () => {
  const s = await setup();
  expect((await s.mia.put(`${s.path}/settings`, { kind: "leads" })).status).toBe(200);
  const backend = await seedSource(h.t.db, "server", [], s.ws, "crm");
  // Ann comes from an ad, returns by mail and asks for a demo. The CRM qualifies her and wins the deal.
  const step = async (who: string, id: string, daysAgo: number, body: object, crm = false) => {
    await s.collect([{ messageId: id, userId: who, context: ads, ...body }]);
    await asSystem(h.t.db, (tx) =>
      tx
        .update(events)
        .set({ receivedAt: new Date(now - daysAgo * DAY), ...(crm && { sourceId: backend.sourceId }) })
        .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, id))),
    );
    await workOut(h.t.db, s.ws);
  };
  const from = (campaign: object) => ({
    type: "page",
    properties: { title: "Pricing" },
    context: { ...ads, campaign },
  });
  await step("ann", "a0", 60, {
    type: "identify",
    traits: { email: "ann@acme.example", first_name: "Ann", company: "Acme" },
  });
  await step("ann", "a1", 60, from({ source: "linkedin", medium: "paid_social", name: "cfo" }));
  await step("ann", "a2", 50, { type: "track", event: "Lead Created" });
  await step("ann", "a3", 30, from({ source: "newsletter", medium: "email" }));
  await step("ann", "a4", 40, { type: "track", event: "Lead Qualified" }, true);
  await step(
    "ann",
    "a5",
    10,
    { type: "track", event: "Deal Won", properties: { value: 12000, currency: "USD" } },
    true,
  );
  // A colleague with a private mailbox who named the company, and someone who gave neither.
  await step("bo", "b0", 5, { type: "identify", traits: { email: "bo@gmail.com", company: "acme" } });
  await step("bo", "b1", 5, from({ source: "newsletter", medium: "email" }));
  await step("cy", "c0", 5, { type: "identify", traits: { email: "cy@gmail.com" } });
  await step("cy", "c1", 5, { type: "track", event: "Lead Created" });

  const p = await s.performance("days=90");
  expect(p).toMatchObject({
    kind: "leads",
    currency: "USD",
    totals: { orders: 2, qualified: 1, won: 1, sales: 12000 },
  });
  expect(p.channels[0]).toMatchObject({ channel: "Paid social", orders: 1, qualified: 1, won: 1, sales: 12000 });
  expect(p.channels.find((c: { channel: string }) => c.channel === "Email")).toMatchObject({
    orders: 0,
    won: 0,
    sales: 0,
  });

  const j = await s.journeys("days=90");
  expect(j.steps).toEqual(["Lead Created", "Lead Qualified", "Deal Won"]);
  expect(j.pace.map((d: number) => Math.round(d))).toEqual([10, 30]);

  const { companies } = (await s.mia.get(`${s.path}/companies?days=90`)).body;
  expect(companies).toHaveLength(1);
  expect(companies[0]).toMatchObject({
    name: expect.stringMatching(/acme/i),
    domain: "acme.example",
    stage: "won",
    value: 12000,
    currency: "USD",
    pages: ["Pricing"],
  });
  expect(companies[0].people.map((x: { email: string }) => x.email).sort()).toEqual([
    "ann@acme.example",
    "bo@gmail.com",
  ]);

  // With more people than the list carries, opening the company reads the rest, by who was here last.
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`
      with p as (insert into profiles (workspace_id, created_at) select ${s.ws}, now() from generate_series(1, 6) returning id),
      n as (select id, row_number() over () as i from p)
      insert into identifiers (workspace_id, type, value, profile_id, first_seen, last_seen) select ${s.ws}, 'email', 'staff' || i || '@acme.example', id, now(), now() from n`),
  );
  const acme = (await s.mia.get(`${s.path}/companies?days=90`)).body.companies[0];
  expect(acme).toMatchObject({ known: 8 });
  expect(acme.people).toHaveLength(5);
  const inside = `${s.path}/companies/people?${new URLSearchParams({ days: "90", key: acme.key })}`;
  const { people } = (await s.mia.get(inside)).body;
  expect(people).toHaveLength(8);
  expect(people.slice(0, 5)).toEqual(acme.people);
  expect(people.map((x: { email: string }) => x.email)).toContain("staff6@acme.example");
  // Someone the list doesn't name still finds where they work.
  const left = people.find((x: { id: string }) => !acme.people.some((y: { id: string }) => y.id === x.id));
  expect((await s.mia.get(`${s.path}/companies?days=90&q=${left.email}`)).body).toMatchObject({ found: 1 });
  expect((await s.mia.get(`${s.path}/companies/people?days=90&key=nobody.example`)).body).toEqual({ people: [] });
  // By a whole name held in two parts.
  await asSystem(h.t.db, (tx) =>
    tx.execute(
      sql`insert into traits (workspace_id, profile_id, name, value, source, at) select ${s.ws}, ${left.id}, n, to_jsonb(v), 'web', now() from (values ('firstName', 'Dee'), ('lastName', 'Van Berg')) x (n, v)`,
    ),
  );
  expect((await s.mia.get(`${s.path}/companies?days=90&q=dee%20van`)).body).toMatchObject({ found: 1 });
  expect((await s.mia.get(`${s.path}/companies?days=90&q=van%20dee`)).body).toMatchObject({ found: 0 });

  // More than are listed have been here since, yet the one customer is counted, and is there when asked for.
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`
      with p as (insert into profiles (workspace_id, created_at) select ${s.ws}, now() from generate_series(1, 205) returning id),
      n as (select id, row_number() over () as i from p),
      m as (insert into identifiers (workspace_id, type, value, profile_id, first_seen, last_seen) select ${s.ws}, 'email', 'x@firm' || i || '.example', id, now(), now() from n)
      insert into visits (workspace_id, person, at, until, landed, said) select ${s.ws}, id::text, ${new Date(now - 1000).toISOString()}::timestamptz, ${new Date(now - 1000).toISOString()}::timestamptz, true, true from n`),
  );
  const many = (await s.mia.get(`${s.path}/companies?days=90`)).body;
  expect(many).toMatchObject({ found: 206, total: 206, stages: { lead: 0, qualified: 0, won: 1 } });
  expect(many.companies).toHaveLength(200);
  expect(many.companies.some((c: { domain: string }) => c.domain === "acme.example")).toBe(false);
  const won = (await s.mia.get(`${s.path}/companies?days=90&stage=won`)).body;
  expect(won).toMatchObject({ found: 206, total: 1, companies: [{ domain: "acme.example" }] });
  expect((await s.mia.get(`${s.path}/companies?days=90&stage=lead`)).body).toMatchObject({
    total: 0,
    stages: { won: 1 },
    companies: [],
  });
});

test("B251 a workspace that sells both ways switches between the two, and one side's events point out what isn't shown", async () => {
  const s = await setup();
  await s.visit("a", 2, {}, [order(80, "z1"), { event: "Lead Created", id: "z2" }]);
  // A shop, for now. The lead is pointed out.
  expect(await s.performance()).toMatchObject({
    kind: "shop",
    views: ["shop"],
    also: "leads",
    totals: { sales: 80, orders: 1 },
  });
  expect(await s.performance("days=7&view=leads")).toMatchObject({ kind: "shop" });
  expect((await s.mia.put(`${s.path}/settings`, { kind: "both" })).status).toBe(200);
  expect(await s.performance()).toMatchObject({
    kind: "shop",
    views: ["shop", "leads"],
    also: null,
    totals: { sales: 80, orders: 1 },
  });
  // The order's money is not the deals' (never added up).
  expect(await s.performance("days=7&view=leads")).toMatchObject({
    kind: "leads",
    totals: { sales: 0, orders: 1, won: 0 },
  });
  expect((await s.journeys("days=7&view=leads")).steps).toEqual(["Lead Created"]);
});

test("B246 B254 a day where the clocks change is a whole day in what is compared, and in the weekly summary", async () => {
  // New York: an hour back on 1 November 2026, and an hour on on 8 March 2026.
  for (const [at, from, to, first, off] of [
    ["2026-11-06T18:00:00Z", "2026-11-02", "2026-11-08", "2026-10-26", ["-04:00", "-05:00"]],
    ["2026-03-13T18:00:00Z", "2026-03-09", "2026-03-15", "2026-03-02", ["-05:00", "-04:00"]],
  ] as const) {
    const s = await shop(h, { destinations: {} }, {});
    await s.publish({ plan: { "*": { unplanned: "allow" } } });
    const day = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
    const sold: [when: string, value: number][] = [
      [`${day(first, -20)}T12:00:00${off[0]}`, 5000],
      [`${day(first, -1)}T23:30:00${off[0]}`, 100],
      [`${first}T00:30:00${off[0]}`, 10],
      // Yesterday's last hour, today's first, and the same a week before.
      [`${day(at.slice(0, 10), -1)}T23:30:00${off[1]}`, 1],
      [`${at.slice(0, 10)}T00:30:00${off[1]}`, 1000],
    ];
    await s.collect(
      sold.map(([when, value], i) => ({
        type: "track",
        event: "Order Completed",
        messageId: `c${i}`,
        anonymousId: `c${i}`,
        timestamp: new Date(when).toISOString(),
        context: ads,
        properties: { order_id: `c${i}`, value, currency: "USD" },
      })),
    );
    await asSystem(h.t.db, (tx) =>
      tx.execute(
        sql`update events set received_at = (body->>'timestamp')::timestamptz, ephemeral = false where workspace_id = ${s.ws}`,
      ),
    );
    await workOut(h.t.db, s.ws);
    skew = Date.parse(`${day(to, 1)}T18:00:00Z`) - now;
    const tz = "America/New_York";
    const p = (await s.mia.get(`${s.path}/performance?from=${from}&to=${to}&tz=${tz}`)).body;
    expect([from, p.previous.sales]).toEqual([from, 10]);
    skew = Date.parse(at) - now;
    const { preview } = (await s.mia.get(`${s.path}/summary?tz=${tz}`)).body;
    expect([at, preview.sections[0].figures[0].value]).toEqual([at, "$1"]);
    skew = 0;
  }
});

test("B254 the weekly summary covers the last 7 whole days, in Slack's, Discord's and an email's own form, on its day and hour", async () => {
  const s = await setup();
  const mail = { campaign: { source: "newsletter", medium: "email", name: "weekly" } };
  await s.visit("a", 2, mail, [
    { event: "Product Viewed" },
    { event: "Product Added" },
    order(120, "w1", { products: [{ product_id: "fig", name: "<Fig> @everyone", price: 120 }] }),
  ]);
  await s.visit("b", 3, {}, [{ event: "Product Viewed" }]);
  await s.visit("c", 9, {}, [order(60, "w2")]);
  // Today isn't over, so it waits for next week.
  await s.visit("d", 0.1, {}, [order(999, "w3")]);
  await s.visit("e", 14.6, {});

  const preview = (await s.mia.get(`${s.path}/summary?tz=UTC`)).body;
  expect(preview.summary).toBeNull();
  expect(preview.preview.sections[0]).toMatchObject({
    side: "shop",
    title: null,
    figures: [
      { label: "Sales", value: "$120", moved: "up 100%" },
      { label: "Orders", value: "1" },
      { label: "Visitors", value: "2" },
    ],
  });
  expect(preview.preview.sections[0].notes).toEqual([
    "Email brought the most, $120.",
    "<Fig> @everyone sold best, 1 of them.",
    "1 person looked at a product but never added to cart.",
  ]);

  expect((await s.mia.put(`${s.path}/summary`, { day: 1, hour: 9, tz: "Asia/Kuala_Lumpur" })).status).toBe(400);
  const sent: { url: string; body: string }[] = [];
  const mailed: { to: string[]; subject: string; html: string }[] = [];
  const deps = (at: number) => ({
    db: h.t.db,
    now: () => new Date(at),
    secretKey: h.secretKey,
    publicUrl: "https://olanva.example",
    fetch: (async (url: string, init: RequestInit) => (
      sent.push({ url: String(url), body: String(init.body) }),
      new Response(null, { status: 204 })
    )) as unknown as typeof fetch,
    mail: async (to: string[], subject: string, _text: string, html?: string) =>
      void mailed.push({ to, subject, html: html ?? "" }),
  });
  const set = async (webhook: string) =>
    (
      await s.mia.put(`${s.path}/summary`, {
        emails: ["mia@shop.example"],
        webhook,
        day: 1,
        hour: 9,
        tz: "Asia/Kuala_Lumpur",
      })
    ).body.summary;
  const row = await set("https://discord.com/api/webhooks/1/secret-abcd");
  expect(row).toMatchObject({ chat: "discord", webhookHint: "abcd" });
  // Monday, 9 in the morning in Kuala Lumpur, which is 1 in the morning UTC.
  const next = new Date(row.nextAt);
  expect([next.getUTCDay(), next.getUTCHours()]).toEqual([1, 1]);
  expect(next.getTime()).toBeGreaterThan(now);

  // Not before its time, once when asked, and once when due.
  await sendSummaries(deps(now));
  expect(sent).toHaveLength(0);
  expect((await s.mia.post(`${s.path}/summary/send`)).status).toBe(202);
  await sendSummaries(deps(now));
  await sendSummaries(deps(now));
  expect(sent).toHaveLength(1);
  const discord = JSON.parse(sent[0]!.body);
  expect(discord).toMatchObject({
    allowed_mentions: { parse: [] },
    embeds: [
      {
        url: `https://olanva.example/w/${s.ws}/performance?days=7`,
        fields: [{ name: "Sales", value: "**$120**\nup 100%" }, {}, {}, {}],
      },
    ],
  });
  expect(mailed[0]).toMatchObject({
    to: ["mia@shop.example"],
    html: expect.stringContaining("&lt;Fig&gt; @everyone sold best"),
  });
  const after = (await s.mia.get(`${s.path}/summary`)).body.summary;
  expect(after).toMatchObject({ asked: false, lastResult: { chat: "sent", email: "sent" }, nextAt: row.nextAt });

  await set("https://hooks.slack.com/services/T/B/x");
  await sendSummaries(deps(next.getTime() + 1000));
  await sendSummaries(deps(next.getTime() + 2000));
  expect(sent).toHaveLength(2);
  expect(JSON.parse(sent[1]!.body).blocks.length).toBeGreaterThan(1);
  expect(sent[1]!.body).not.toContain("<Fig>");
  expect(new Date((await s.mia.get(`${s.path}/summary`)).body.summary.nextAt).getTime()).toBe(next.getTime() + 7 * DAY);
  expect((await s.mia.del(`${s.path}/summary`)).status).toBe(204);
});

test("B257 what ads cost is read from Meta and Google, set against the sales their own links brought, and names a campaign no sale mentions", async () => {
  const s = await setup();
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const connect = async (name: string, module: string, secrets: object, settings: object) => {
    expect((await s.mia.put(`${s.path}/connections/${name}`, { module, secrets })).status).toBe(200);
    expect(
      (await s.mia.post(`${s.path}/sources`, { name, type: "connector", module, connection: name, settings })).status,
    ).toBe(201);
  };
  await connect("meta-ads", "meta-ads-spend", { accessToken: "t".repeat(30) }, { accountId: "act_1234567" });
  await connect(
    "google-ads",
    "google-ads-spend",
    { serviceAccountKey: JSON.stringify({ client_email: "f@x.iam", private_key: privateKey }) },
    { customerId: "123-456-7890" },
  );
  // A sale from Meta's campaign, one from LinkedIn on the same channel, and one from Google that only the click names.
  await s.visit("a", 2, { campaign: { source: "facebook", medium: "paid_social", name: "Spring sale" } }, [
    order(300, "c1"),
  ]);
  await s.visit("b", 2, { campaign: { source: "linkedin", medium: "paid_social", name: "cfo" } }, [order(900, "c2")]);
  await s.visit("c", 2, { url: "https://shop.example/?gclid=x9" }, [order(50, "c3")]);

  const calls: string[] = [];
  let token = "ok";
  const vendor = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("graph.facebook.com")) {
      if (token === "expired")
        return Response.json({ error: { message: "Session has expired", code: 190 } }, { status: 400 });
      const u = new URL(url);
      expect(u.pathname).toBe("/v27.0/act_1234567/insights");
      // Two pages.
      const row = (campaign_id: string, campaign_name: string, spend: string) => ({
        campaign_id,
        campaign_name,
        spend,
        account_currency: "USD",
        clicks: "10",
        impressions: "100",
        date_start: day(2),
        date_stop: day(2),
      });
      return u.searchParams.get("after")
        ? Response.json({ data: [row("m2", "Brand", "20.00")], paging: { cursors: { after: "z" } } })
        : Response.json({
            data: [row("m1", "Spring_Sale", "100.00")],
            paging: { cursors: { after: "y" }, next: "https://next" },
          });
    }
    if (url.includes("oauth2")) return Response.json({ access_token: "g", expires_in: 3600 });
    expect(url).toBe("https://googleads.googleapis.com/v26/customers/1234567890/googleAds:searchStream");
    expect(JSON.stringify(init?.headers)).not.toContain("developer-token");
    const byAd = String(init?.body).includes("FROM ad_group_ad");
    return Response.json([
      {
        results: [
          {
            campaign: { id: "77", name: "Search", advertisingChannelType: "SEARCH" },
            customer: { currencyCode: "USD" },
            segments: { date: day(1) },
            metrics: { costMicros: "30000000", clicks: "5", impressions: "50" },
            // A search ad has no name of its own.
            ...(byAd && {
              adGroup: { id: "5", name: "Pots" },
              adGroupAd: { ad: { id: "55", responsiveSearchAd: { headlines: [{ text: "Clay pots" }] } } },
            }),
          },
        ],
      },
    ]);
  }) as unknown as typeof fetch;
  const read = (at: number) =>
    pullSources({ db: h.t.db, now: () => new Date(at), secretKey: h.secretKey, fetch: vendor });
  await read(now);

  const { spend, totals, series } = await s.performance();
  expect(spend).toMatchObject({ total: 150, currency: "USD", left: [], orders: 2, sales: 350 });
  expect(totals.spend).toBe(150);
  expect(series.reduce((n: number, d: { spend: number }) => n + d.spend, 0)).toBe(150);
  expect(spend.campaigns).toMatchObject([
    { campaign: "Spring_Sale", spend: 100, matched: true, orders: 1, sales: 300 },
    { campaign: "Search", channel: "Paid search", spend: 30, matched: false },
    { campaign: "Brand", spend: 20, matched: false },
  ]);

  // B382: Google's by ad too.
  expect((await s.mia.get(`${s.path}/campaign?platform=google&of=77`)).body).toMatchObject({
    ads: [{ id: "55", ad: "Clay pots", group: "Pots", spend: 30, orders: 0 }],
    rest: 0,
  });

  // Selling both ways, a campaign that only brings leads costs the leads side, not the shop.
  await s.visit("e", 1, { campaign: { source: "facebook", medium: "paid_social", name: "Brand" } }, [
    { event: "Lead Created", id: "l9" },
  ]);
  expect((await s.mia.put(`${s.path}/settings`, { kind: "both" })).status).toBe(200);
  expect((await s.performance()).spend).toMatchObject({ total: 130, elsewhere: { campaigns: ["Brand"], spend: 20 } });
  expect((await s.performance("days=7&view=leads")).spend).toMatchObject({
    total: 50,
    orders: 1,
    elsewhere: { campaigns: ["Spring_Sale"], spend: 100 },
  });

  // Read again within the hour it waits. After it, a refusal is put in words and what was read stays.
  const before = calls.length;
  await read(now + 10 * 60_000);
  expect(calls).toHaveLength(before);
  token = "expired";
  await read(now + 2 * 3_600_000);
  const meta = (await s.mia.get(`${s.path}/sources`)).body.sources.find((x: { name: string }) => x.name === "meta-ads");
  expect(meta.cost).toMatchObject({
    spend: 120,
    currency: "USD",
    error: expect.stringContaining("Make a new one and connect again"),
  });
});

test("B257 an ad account that wasn't read for weeks has the cost of every day once it is read again", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/connections/meta-ads`, {
    module: "meta-ads-spend",
    secrets: { accessToken: "t".repeat(30) },
  });
  const made = await s.mia.post(`${s.path}/sources`, {
    name: "meta-ads",
    type: "connector",
    module: "meta-ads-spend",
    connection: "meta-ads",
    settings: { accountId: "7654321" },
  });
  expect(made.status).toBe(201);
  // Ten a day, on every day asked for, until it spends no more.
  let spends = true;
  const asked: string[] = [];
  const vendor = (async (input: string | URL) => {
    const u = new URL(String(input));
    const { since, until } = JSON.parse(u.searchParams.get("time_range")!);
    if (u.pathname.includes("7654321") && u.searchParams.get("level") === "campaign") asked.push(since);
    const data = [];
    for (let t = Date.parse(since); spends && t <= Date.parse(until); t += DAY) {
      const on = new Date(t).toISOString().slice(0, 10);
      data.push({
        campaign_id: "m1",
        campaign_name: "Spring",
        ad_id: "a1",
        ad_name: "Pots",
        adset_id: "s1",
        adset_name: "All",
        spend: "10.00",
        account_currency: "USD",
        clicks: "1",
        impressions: "9",
        date_start: on,
        date_stop: on,
      });
    }
    return Response.json({ data });
  }) as unknown as typeof fetch;
  const read = (at: number) =>
    pullSources({ db: h.t.db, now: () => new Date(at), secretKey: h.secretKey, fetch: vendor });
  const source = `${s.path}/sources/${made.body.source.id}`;
  const day = (at: number) => new Date(at).toISOString().slice(0, 10);
  await read(now);
  expect((await s.mia.patch(source, { paused: true })).status).toBe(200);
  await read(now + 20 * DAY);
  expect((await s.mia.patch(source, { paused: false })).status).toBe(200);
  await read(now + 50 * DAY);
  const days = await asSystem(h.t.db, (tx) =>
    tx
      .select({ day: adCosts.day })
      .from(adCosts)
      .where(sql`${adCosts.workspaceId} = ${s.ws}`)
      .orderBy(adCosts.day),
  );
  expect(days.map((d) => d.day)).toEqual(Array.from({ length: 140 }, (_, i) => day(now + (i - 89) * DAY)));
  // And back to a month at a time.
  await read(now + 50 * DAY + 2 * 3_600_000);
  expect(asked.splice(0)).toEqual([day(now - 89 * DAY), day(now - 29 * DAY), day(now + 21 * DAY)]);
  // One that spends nothing is read a month at a time too.
  spends = false;
  await read(now + 80 * DAY);
  await read(now + 80 * DAY + 2 * 3_600_000);
  expect(asked).toEqual([day(now + 21 * DAY), day(now + 51 * DAY)]);
});

test("B366 what a campaign cost stays after it is archived, and what was archived before is one line", async () => {
  const s = await setup();
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  expect(
    (
      await s.mia.put(`${s.path}/connections/meta-ads`, {
        module: "meta-ads-spend",
        secrets: { accessToken: "t".repeat(30) },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await s.mia.post(`${s.path}/sources`, {
        name: "meta-ads",
        type: "connector",
        module: "meta-ads-spend",
        connection: "meta-ads",
        settings: { accountId: "1234567" },
      })
    ).status,
  ).toBe(201);
  let listed = [
    ["m1", "Spring", 100],
    ["m2", "Brand", 20],
  ] as [string, string, number][];
  // 30 of it was archived before Olanva read any.
  let whole = 150;
  const vendor = (async (input: string | URL) => {
    const row = (spend: number, more: object = {}) => ({
      spend: spend.toFixed(2),
      account_currency: "USD",
      inline_link_clicks: "4",
      clicks: "9",
      impressions: "100",
      date_start: day(2),
      ...more,
    });
    return Response.json({
      data:
        new URL(String(input)).searchParams.get("level") === "account"
          ? [row(whole)]
          : listed.map(([campaign_id, campaign_name, spend]) => row(spend, { campaign_id, campaign_name })),
    });
  }) as unknown as typeof fetch;
  const read = (at: number) =>
    pullSources({ db: h.t.db, now: () => new Date(at), secretKey: h.secretKey, fetch: vendor });
  const campaigns = async () =>
    (await s.performance()).spend.campaigns.map((c: { campaign: string; spend: number }) => [c.campaign, c.spend]);
  await read(now);
  const before = [
    ["Spring", 100],
    ["Archived or deleted campaigns", 30],
    ["Brand", 20],
  ];
  expect(await campaigns()).toEqual(before);

  listed = [["m2", "Brand", 25]];
  whole = 155;
  await read(now + 2 * 3_600_000);
  expect(await campaigns()).toEqual([
    ["Spring", 100],
    ["Archived or deleted campaigns", 30],
    ["Brand", 25],
  ]);
});

test("B382 a campaign opens to what each ad cost and brought, by the ad its link names, and says what no ad accounts for", async () => {
  const s = await setup();
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  expect(
    (
      await s.mia.put(`${s.path}/connections/meta-ads`, {
        module: "meta-ads-spend",
        secrets: { accessToken: "t".repeat(30) },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await s.mia.post(`${s.path}/sources`, {
        name: "meta-ads",
        type: "connector",
        module: "meta-ads-spend",
        connection: "meta-ads",
        settings: { accountId: "1234567" },
      })
    ).status,
  ).toBe(201);
  const sale = (person: string, value: number, content?: string) =>
    s.visit(
      person,
      2,
      { campaign: { source: "facebook", medium: "paid_social", name: "Spring", ...(content && { content }) } },
      [order(value, `${person}1`)],
    );
  await sale("a", 300, "901");
  await sale("b", 40, "Old video");
  await sale("c", 70, "Twin");
  await sale("d", 25);

  // Each week asked for by ad, and one that is refused the first time.
  const weeks: { since: string; until: string }[] = [];
  let refuse = true;
  const vendor = (async (input: string | URL) => {
    const q = new URL(String(input)).searchParams;
    const row = (spend: number, more: object) => ({
      spend: String(spend),
      account_currency: "USD",
      inline_link_clicks: "4",
      impressions: "100",
      date_start: day(2),
      ...more,
    });
    const campaign = { campaign_id: "m1", campaign_name: "Spring" };
    if (q.get("level") === "account") return Response.json({ data: [row(200, {})] });
    if (q.get("level") === "campaign") return Response.json({ data: [row(200, campaign)] });
    const week = JSON.parse(q.get("time_range")!) as { since: string; until: string };
    if (refuse && week.until >= day(40))
      return Response.json({ error: { message: "Request Timed Out", code: 2 } }, { status: 500 });
    weeks.push(week);
    if (week.since > day(2) || week.until < day(2))
      return Response.json({
        data: [{ ...row(5, campaign), date_start: week.since, adset_id: "s1", ad_id: "900", ad_name: "Long gone" }],
      });
    const ad = (ad_id: string, ad_name: string, adset_id: string, adset_name: string, spend: number) =>
      row(spend, { ...campaign, ad_id, ad_name, adset_id, adset_name });
    return Response.json({
      data: [
        ad("901", "Carousel", "s1", "Broad", 90),
        ad("902", "Old video", "s1", "Broad", 50),
        ad("903", "Twin", "s1", "Broad", 20),
        ad("904", "Twin", "s2", "Women 25 to 40", 10),
      ],
    });
  }) as unknown as typeof fetch;
  const read = (at: number) =>
    pullSources({ db: h.t.db, now: () => new Date(at), secretKey: h.secretKey, fetch: vendor });
  const source = async () =>
    (await s.mia.get(`${s.path}/sources`)).body.sources.find((x: { name: string }) => x.name === "meta-ads");

  await read(now);
  expect((await source()).cost.error).toContain("What each campaign cost is up to date, but not each ad");
  expect((await s.performance("days=7")).spend).toMatchObject({ total: 200, campaigns: [{ id: "m1", split: false }] });

  // It goes on from the last week it has.
  const reached = weeks.at(-1)!;
  refuse = false;
  weeks.length = 0;
  await read(now + 61 * 60_000);
  expect((await source()).cost.error).toBeNull();
  expect(weeks[0]!.since).toBe(reached.since);
  expect(weeks.at(-1)!.until).toBe(day(0));
  weeks.length = 0;
  await read(now + 122 * 60_000);
  expect(weeks).toHaveLength(1);

  expect((await s.performance("days=7")).spend.campaigns).toMatchObject([{ id: "m1", split: true, sales: 435 }]);
  const { body } = await s.mia.get(`${s.path}/campaign?platform=meta&of=m1&days=7`);
  expect(body.ads.map((x: any) => [x.ad, x.group, x.spend, x.orders, x.sales])).toEqual([
    ["Carousel", "Broad", 90, 1, 300],
    ["Old video", "Broad", 50, 1, 40],
    ["Twin", "Broad", 20, 0, 0],
    ["Twin", "Women 25 to 40", 10, 0, 0],
  ]);
  // Two ads are called Twin, so neither is given its sale. 30 went on no ad.
  expect(body).toMatchObject({ currency: "USD", rest: 30, untold: { orders: 2, sales: 95 } });

  // The split by ad calls an id by its name.
  const { rows } = (await s.mia.get(`${s.path}/breakdown?by=content&days=7`)).body;
  expect(rows.find((r: { name: string }) => r.name === "901")).toMatchObject({ title: "Carousel", sales: 300 });
});

test("B271 LinkedIn's and TikTok's costs are read too, and a name two platforms share goes to the one that brought the sale", async () => {
  const s = await setup();
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const connect = async (module: string, settings: object) => {
    expect(
      (await s.mia.put(`${s.path}/connections/${module}`, { module, secrets: { accessToken: "t".repeat(30) } })).status,
    ).toBe(200);
    expect(
      (await s.mia.post(`${s.path}/sources`, { name: module, type: "connector", module, connection: module, settings }))
        .status,
    ).toBe(201);
  };
  await connect("linkedin-ads-spend", { accountId: "502840441" });
  await connect("tiktok-ads-spend", { advertiserId: "7000000000000000001" });
  const from = (source: string, medium: string, name: string) => ({ campaign: { source, medium, name } });
  await s.visit("a", 2, from("linkedin", "paid_social", "Spring sale"), [order(500, "p1")]);
  await s.visit("b", 2, from("tiktok", "paid_social", "Spring sale"), [order(70, "p2")]);
  // An ad tagged as plain social. Its source still says whose it was.
  await s.visit("c", 2, from("tiktok", "social", "spring_sale"), [order(30, "p3")]);
  // The same name on a platform with no costs here is nobody else's.
  await s.visit("d", 2, from("pinterest", "paid_social", "Spring sale"), [order(1000, "p4")]);

  const asked: URL[] = [];
  let slow = false;
  const vendor = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    asked.push(u);
    const sent = init?.headers as Record<string, string>;
    if (u.host === "api.linkedin.com") {
      expect(sent).toMatchObject({ authorization: `Bearer ${"t".repeat(30)}`, "x-restli-protocol-version": "2.0.0" });
      if (u.pathname === "/rest/adAnalytics") {
        const [y, m, d] = day(2).split("-").map(Number);
        return Response.json({
          elements: [
            {
              dateRange: { start: { year: y, month: m, day: d } },
              pivotValues: ["urn:li:sponsoredCampaign:301"],
              costInLocalCurrency: "199.91833",
              clicks: 12,
              impressions: 900,
            },
          ],
        });
      }
      if (u.pathname === "/rest/adAccounts/502840441") return Response.json({ currency: "USD" });
      expect(u.pathname + u.search).toBe("/rest/adAccounts/502840441/adCampaigns?ids=List(301)");
      return Response.json({ results: { 301: { name: "Spring Sale" } } });
    }
    expect(sent["access-token"]).toBe("t".repeat(30));
    if (slow) return Response.json({ code: 40105, message: "Access token is incorrect or has been revoked." });
    if (u.pathname.endsWith("/advertiser/info/"))
      return Response.json({ code: 0, message: "OK", data: { list: [{ currency: "USD" }] } });
    const q = u.searchParams;
    // Never more than the 30 days it answers for.
    expect((Date.parse(q.get("end_date")!) - Date.parse(q.get("start_date")!)) / DAY).toBeLessThan(30);
    const mine = q.get("start_date")! <= day(2) && day(2) <= q.get("end_date")!;
    const row = (id: string, name: string, spend: string) => ({
      dimensions: { campaign_id: id, stat_time_day: `${day(2)} 00:00:00` },
      metrics: { campaign_name: name, spend, clicks: "8", impressions: "80" },
    });
    // Two pages, a row each.
    return Response.json({
      code: 0,
      message: "OK",
      data: {
        list: mine ? [q.get("page") === "1" ? row("901", "Spring sale", "40.00") : row("902", "Teaser", "10.00")] : [],
        page_info: { total_number: mine ? 2 : 0 },
      },
    });
  }) as unknown as typeof fetch;
  const read = (at: number) =>
    pullSources({ db: h.t.db, now: () => new Date(at), secretKey: h.secretKey, fetch: vendor });
  await read(now);
  expect(asked.find((u) => u.pathname === "/rest/adAnalytics")!.search).toContain(
    "accounts=List(urn%3Ali%3AsponsoredAccount%3A502840441)",
  );
  // The 90 days of the first read, in three.
  expect(new Set(asked.map((u) => u.searchParams.get("start_date")).filter(Boolean)).size).toBe(3);

  const { spend } = await s.performance();
  expect(spend.campaigns).toMatchObject([
    { campaign: "Spring Sale", platform: "linkedin", orders: 1, sales: 500, matched: true },
    { campaign: "Spring sale", platform: "tiktok", spend: 40, orders: 2, sales: 100, matched: true },
    { campaign: "Teaser", platform: "tiktok", spend: 10, matched: false },
  ]);
  expect(spend.total).toBeCloseTo(249.91833, 6);
  expect(spend).toMatchObject({ orders: 3, sales: 600 });

  slow = true;
  await read(now + 2 * 3_600_000);
  const tiktok = (await s.mia.get(`${s.path}/sources`)).body.sources.find(
    (x: { name: string }) => x.name === "tiktok-ads-spend",
  );
  expect(tiktok.cost).toMatchObject({ spend: 50, error: expect.stringContaining("Make a new one and connect again") });
});

test("B272 a platform's exported file becomes its costs once, however it is laid out, and gives way to a connected account", async () => {
  const s = await setup();
  const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  expect((await s.mia.put(`${s.path}/settings`, { currency: "USD" })).status).toBe(200);
  await s.visit("a", 2, { campaign: { source: "bing", medium: "cpc", name: "Autumn, boots" } }, [order(300, "f1")]);
  await s.visit("b", 2, { campaign: { source: "podcast", medium: "audio", name: "Anna's show" } }, [order(90, "f2")]);
  const look = async (platform: string, csv: string, more = {}) =>
    (await s.mia.post(`${s.path}/spend/preview`, { csv, spec: { platform, ...more } })).body;
  const add = (platform: string, csv: string, more = {}) =>
    s.mia.post(`${s.path}/spend`, { csv, spec: { platform, ...more } });

  // Lines above, a total and a copyright below, two ad groups a campaign, and a cost a click beside the cost.
  const microsoft = [
    '"Report Name: Campaigns"',
    `"Report Time: ${day(3)}"`,
    "",
    '"Day","Campaign","Ad group","Currency code","Clicks","CPC","Spend"',
    `"${day(3)}","Autumn, boots","A","USD","10","1.00","1,010.00"`,
    `"${day(3)}","Autumn, boots","B","USD","5","1.00","5.50"`,
    `"${day(2)}","Brand","A","USD","1","2.00","2.00"`,
    '"Total","","","","16","","1,017.50"',
    '"\u00a92026 Microsoft Corporation. All rights reserved."',
  ].join("\r\n");
  const seen = await look("microsoft", microsoft);
  expect(seen).toMatchObject({
    needs: [],
    said: true,
    columns: { campaign: "Campaign", cost: "Spend", day: "Day", clicks: "Clicks", currency: "Currency code" },
    total: [{ currency: "USD", amount: 1017.5 }],
    campaignCount: 2,
    skippedCount: 1,
    skipped: [{ line: 7, why: "a total of the other rows" }],
    covered: 0,
  });
  // Looking adds nothing. Adding it twice counts once.
  expect((await s.performance()).spend).toBeNull();
  for (let i = 0; i < 2; i++)
    expect((await add("microsoft", microsoft)).body).toEqual({ days: 2, campaigns: 2, skipped: 1 });
  const { spend } = await s.performance();
  expect(spend).toMatchObject({ total: 1017.5, orders: 1, sales: 300 });
  expect(spend.campaigns[0]).toMatchObject({
    campaign: "Autumn, boots",
    platform: "microsoft",
    channel: "Paid search",
    spend: 1015.5,
    clicks: 15,
    orders: 1,
  });

  // Tabs, the currency only in a column's name, and no days, so it asks which and shares them out.
  const totals =
    "Campaign name\tAmount spent (EUR)\tCost per result (EUR)\tEnds\nTeaser\t70,00\t1,20\tOngoing\n\t70,00\t\t\n";
  expect(await look("snapchat", totals)).toMatchObject({
    needs: ["period"],
    currency: "EUR",
    said: true,
    total: [{ currency: "EUR", amount: 70 }],
  });
  expect((await add("snapchat", totals)).status).toBe(400);
  const week = { period: { from: day(6), to: day(0) } };
  expect((await look("snapchat", totals, week)).series).toHaveLength(7);
  // A row over several days, as Meta exports them.
  expect(
    (
      await look(
        "meta",
        `Campaign name,Reporting starts,Reporting ends,Amount spent (USD)\nLong,${day(3)},${day(0)},40\n`,
      )
    ).series.map((d: any) => d.amount),
  ).toEqual([10, 10, 10, 10]);

  // A podcast has no platform. The campaign's name ties its cost to the sale, which joins the total.
  expect(
    (
      await s.mia.post(`${s.path}/spend/one`, {
        platform: "other",
        campaign: "Anna's show",
        amount: "60",
        currency: "USD",
        period: { from: day(2), to: day(-3) },
      })
    ).body,
  ).toEqual({ days: 6 });
  const both = (await s.performance()).spend;
  // Three of its six days have come.
  expect(both).toMatchObject({ total: 1047.5, orders: 2, sales: 390 });
  expect(both.campaigns.find((x: any) => x.platform === "other")).toMatchObject({
    campaign: "Anna's show",
    spend: 30,
    orders: 1,
    sales: 90,
    matched: true,
  });
  const page = (await s.mia.get(`${s.path}/spend`)).body;
  expect(page.platforms.find((p: any) => p.platform === "microsoft")).toMatchObject({
    spend: 1017.5,
    added: day(2),
    accounts: [],
  });
  const show = page.added.find((x: any) => x.campaign === "Anna's show");
  expect(show).toMatchObject({ amount: 60, from: day(2), to: day(-3) });
  expect((await s.mia.post(`${s.path}/spend/remove`, { source: show.source, campaign: show.id })).status).toBe(204);
  expect((await s.performance()).spend.total).toBe(1017.5);

  // Files that stop days ago are named, as sales go on without them.
  expect((await add("pinterest", `Campaign,Date,Spend\nPins,${day(5)},10\n`, { currency: "USD" })).status).toBe(200);
  expect((await s.performance()).spend.ended).toEqual([{ platform: "pinterest", day: day(5) }]);

  // Once the account is connected, its own days count and the file's others stay.
  expect(
    (await add("meta", `Campaign,Day,Cost\nOld,${day(4)},7\nOld,${day(1)},500\n`, { currency: "USD" })).status,
  ).toBe(200);
  expect(
    (
      await s.mia.put(`${s.path}/connections/meta-ads`, {
        module: "meta-ads-spend",
        secrets: { accessToken: "t".repeat(30) },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await s.mia.post(`${s.path}/sources`, {
        name: "meta-ads",
        type: "connector",
        module: "meta-ads-spend",
        connection: "meta-ads",
        settings: { accountId: "1234567" },
      })
    ).status,
  ).toBe(201);
  const vendor = (async () =>
    Response.json({
      data: [{ campaign_id: "m1", campaign_name: "Old", spend: "20", account_currency: "USD", date_start: day(1) }],
    })) as unknown as typeof fetch;
  await pullSources({ db: h.t.db, now: () => new Date(now), secretKey: h.secretKey, fetch: vendor });
  expect((await s.performance()).spend.total).toBe(1017.5 + 10 + 7 + 20);
  expect((await look("meta", `Campaign,Day,Cost\nOld,${day(1)},500\n`)).covered).toBe(1);
});

test("B302 a slow page's answer is shared for a while, by its own workspace only, until something there changes", async () => {
  // Every answer counts as slow here.
  const slow = await harness(() => new Date(now), undefined, undefined, undefined, { over: 0, keep: 60_000 });
  try {
    const [a, b] = [await shop(slow, { destinations: {} }, {}), await shop(slow, { destinations: {} }, {})];
    for (const s of [a, b]) expect((await s.publish({ plan: { "*": { unplanned: "allow" } } })).status).toBe(200);
    const orders = async (s: typeof a) => (await s.mia.get(`${s.path}/performance?days=7`)).body.totals.orders;
    const sell = (s: typeof a, id: string) =>
      s.collect([
        {
          type: "track",
          event: "Order Completed",
          messageId: id,
          anonymousId: "v1",
          context: ads,
          properties: { order_id: id, value: 10, currency: "USD" },
        },
      ]);
    await sell(a, "o1");
    expect([await orders(a), await orders(b)]).toEqual([1, 0]);
    await sell(a, "o2");
    expect(await orders(a)).toBe(1);
    // Another question isn't the same answer.
    expect((await a.mia.get(`${a.path}/performance?days=30`)).body.totals.orders).toBe(2);
    expect((await a.mia.put(`${a.path}/settings`, { currency: "EUR" })).status).toBe(200);
    expect(await orders(a)).toBe(2);
    expect(await orders(b)).toBe(0);

    // Someone erased is in none of them, though the worker erased them after the request was answered.
    await a.collect([
      {
        type: "identify",
        messageId: "ann-id",
        userId: "u-ann",
        anonymousId: "v1",
        traits: { email: "ann@acme.example" },
        context: ads,
      },
      {
        type: "track",
        event: "Order Completed",
        messageId: "o3",
        userId: "u-ann",
        context: ads,
        properties: { order_id: "o3", value: 10, currency: "USD" },
      },
    ]);
    const names = async () => JSON.stringify((await a.mia.get(`${a.path}/companies?days=90`)).body);
    expect(await names()).toContain("ann@acme.example");
    expect(
      (await a.mia.post(`${a.path}/privacy/requests`, { kind: "erase", type: "email", value: "ann@acme.example" }))
        .status,
    ).toBeLessThan(300);
    expect(await names()).toContain("ann@acme.example");
    await runPrivacy(await a.deps());
    expect(await names()).not.toContain("ann@acme.example");
  } finally {
    await slow.close();
  }
});

test("B248 B251 a time no clock shows, or a letter no database holds, breaks no page", async () => {
  const s = await setup();
  const at = (timestamp: string, id: string) => ({
    type: "track",
    event: "Order Completed",
    messageId: id,
    anonymousId: "v1",
    timestamp,
    properties: { order_id: id, value: `1.${"0".repeat(20_000)}`, currency: "USD" },
    context: { ...ads, offline: "store" },
  });
  await s.collect([
    at("0000-01-01T00:00:00Z", "zero"),
    at("2026-01-01T00:00:00+23:00", "far"),
    at(`2026-01-01T00:00:00.${"1".repeat(200)}Z`, "long"),
  ]);
  await s.collect([
    {
      type: "page",
      messageId: "nul",
      anonymousId: "v2\u0000\ud83d",
      context: { ...ads, page: { url: "https://shop.example/?utm_source=a%00b&utm_medium=cpc" } },
      properties: { ["k\u0000"]: "\ud83d" },
    },
  ]);
  for (const page of ["performance", "journeys", "companies"])
    expect((await s.mia.get(`${s.path}/${page}?days=7`)).status, page).toBe(200);
  expect(
    await asSystem(h.t.db, (tx) => tx.$count(events, and(eq(events.workspaceId, s.ws), eq(events.eventId, "nul")))),
  ).toBe(1);
});

test("B311 a workspace's numbers can be asked for in another currency, at the rate of the day", async () => {
  const s = await setup();
  await s.visit("v1", 1, {}, [order(100, "c1")]);
  const before = new Date(now - 4 * DAY).toISOString().slice(0, 10);
  await asSystem(h.t.db, (tx) =>
    tx
      .insert(fxRates)
      .values([
        { currency: "USD", day: before, perEur: "1" },
        { currency: "MYR", day: before, perEur: "4" },
      ])
      .onConflictDoNothing(),
  );
  const p = await s.performance("days=7&currency=myr");
  expect([p.currency, p.totals.sales]).toEqual(["MYR", 400]);
  expect((await s.performance()).totals.sales).toBe(100);
  expect((await s.mia.get(`${s.path}/performance?days=7&currency=nope`)).status).toBe(400);
});

test("B316 B317 B318 B320 sales split by page, country, device and ad, and a page narrowed to one shows only what it brought", async () => {
  const s = await setup();
  const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
  const come = (
    who: string,
    daysAgo: number,
    path: string,
    country: string,
    agent: string,
    campaign: object | undefined,
    did: Parameters<typeof s.visit>[3] = [],
  ) =>
    s.visit(
      who,
      daysAgo,
      {
        url: `https://shop.example${path}`,
        ...(campaign && { campaign }),
        more: { location: { country }, userAgent: agent },
      },
      did,
    );
  const meta = (content: string) => ({
    source: "facebook",
    medium: "paid_social",
    name: "spring",
    content,
    term: "figs",
  });
  await come("a", 3, "/sale/", "MY", PHONE, meta("video"), [order(100, "o1")]);
  await come("b", 2, "/sale", "SG", "Mozilla/5.0 (Windows NT 10.0)", meta("photo"), [order(40, "o2")]);
  await come("c", 2, "/", "SG", PHONE, undefined, [order(7, "o3")]);
  await come("d", 1, "/", "MY", PHONE, undefined);
  const by = async (k: string, q = "") =>
    (await s.mia.get(`${s.path}/breakdown?by=${k}&days=7${q}`)).body.rows.map((r: any) => [
      r.name,
      r.visitors,
      r.orders,
      r.sales,
    ]);
  expect(await by("page")).toEqual([
    ["/sale", 2, 2, 140],
    ["/", 2, 1, 7],
  ]);
  expect(await by("country")).toEqual([
    ["MY", 2, 1, 100],
    ["SG", 2, 2, 47],
  ]);
  expect(await by("device")).toEqual([
    ["phone", 3, 2, 107],
    ["computer", 1, 1, 40],
  ]);
  expect(await by("content")).toEqual([
    ["video", 1, 1, 100],
    ["photo", 1, 1, 40],
    [null, 2, 1, 7],
  ]);
  expect(await by("term", "&country=SG")).toEqual([
    ["figs", 1, 1, 40],
    [null, 1, 1, 7],
  ]);
  expect((await s.mia.get(`${s.path}/breakdown?by=password`)).status).toBe(400);

  const only = async (q: string) => {
    const p = await s.performance(`days=7&${q}`);
    return [p.totals.sales, p.totals.orders, p.totals.visitors, p.products[0]?.units ?? 0, p.spend];
  };
  expect(await only("country=SG")).toEqual([47, 2, 2, 2, null]);
  expect(await only("country=SG&device=phone")).toEqual([7, 1, 1, 1, null]);
  expect(await only("channel=Paid social")).toEqual([140, 2, 2, 2, null]);
  expect(await only("content=")).toEqual([7, 1, 2, 1, null]);
  expect(await only("page=/nowhere")).toEqual([0, 0, 0, 0, null]);
});

test("B329 several sites in one business are told apart, and going from one to another isn't being sent by someone else", async () => {
  const s = await setup();
  await seedSource(h.t.db, "browser", ["https://www.lp.example"], s.ws, "landing");
  const ad = { source: "facebook", medium: "paid_social", name: "spring" };
  await s.visit("a", 3, { url: "https://www.lp.example/", campaign: ad }, [order(100, "s1")]);
  await s.visit("b", 2, { url: "https://shop.example/", referrer: "https://blog.example/" }, [order(40, "s2")]);
  // An hour later on the other site, with a link between them. It says nothing of how they came.
  await s.visit("a", 2.9, { url: "https://shop.example/cart", referrer: "https://lp.example/" }, [order(7, "s3")]);
  const rows = async (k: string, q = "") =>
    (await s.mia.get(`${s.path}/breakdown?by=${k}&days=7${q}`)).body.rows.map((r: any) => [
      r.name,
      r.note,
      r.visitors,
      r.sales,
    ]);
  expect(await rows("site")).toEqual([
    ["lp.example", null, 1, 107],
    ["shop.example", null, 2, 40],
  ]);
  // Two home pages stay two.
  expect(await rows("page")).toEqual([
    ["/", "lp.example", 1, 107],
    ["/", "shop.example", 1, 40],
    ["/cart", "shop.example", 1, 0],
  ]);
  expect(await rows("host")).toEqual([
    [null, null, 1, 107],
    ["blog.example", null, 1, 40],
  ]);
  const p = await s.performance("days=7&site=lp.example");
  expect([p.sites, p.totals.sales, p.totals.visitors]).toEqual([2, 107, 1]);
});

test("B331 a landing page says who it brought, what they did and what its ads cost, and never splits a cost between pages", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  const lp = await seedSource(h.t.db, "browser", ["https://lp.example"], s.ws, "landing");
  const add = async (url: string, name = "") => (await s.mia.post(`${s.path}/landing-pages`, { url, name })).body;
  expect(await add("https://lp.example/spring/?utm_source=x#top", "Spring")).toMatchObject({ name: "Spring" });
  expect((await add("https://lp.example/autumn")).name).toBe("lp.example/autumn");
  expect((await s.mia.post(`${s.path}/landing-pages`, { url: "https://lp.example/spring" })).status).toBe(409);
  await add("https://elsewhere.example/");
  const ad = (name: string) => ({ source: "facebook", medium: "paid_social", name });
  await s.visit("a", 3, { url: "https://lp.example/spring", campaign: ad("Spring Sale") }, [order(100, "l1")]);
  await s.visit("b", 2, { url: "https://lp.example/spring", campaign: ad("Everything") });
  await s.visit("c", 2, { url: "https://lp.example/autumn", campaign: ad("Everything") }, [order(20, "l2")]);
  await s.visit("d", 1, { url: "https://shop.example/gift", campaign: ad("Gifts") });
  await s.visit("e", 1, { url: "https://lp.example/spring" });
  const cost = {
    workspaceId: s.ws,
    sourceId: lp.sourceId,
    clicks: 1,
    impressions: 1,
    platform: "meta",
    channel: "Paid social",
    currency: "USD",
    day: new Date(now - 2 * DAY).toISOString().slice(0, 10),
  };
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values([
      { ...cost, campaignId: "1", campaign: "spring-sale", spend: 30 },
      { ...cost, campaignId: "2", campaign: "Everything", spend: 50 },
    ]),
  );

  const r = (await s.mia.get(`${s.path}/landing-pages?days=7`)).body;
  const [spring, autumn, other] = r.pages;
  expect(spring).toMatchObject({
    name: "Spring",
    url: "https://lp.example/spring/",
    covered: true,
    visitors: 3,
    quick: 3,
    orders: 1,
    sales: 100,
    spend: 30,
  });
  expect(spring.seenAt).not.toBeNull();
  expect(spring.campaigns).toMatchObject([
    { campaign: "Spring Sale", platform: "meta", visitors: 1, sales: 100, spend: 30, pages: 1 },
    { campaign: "Everything", visitors: 1, sales: 0, spend: null, pages: 2, costs: true },
  ]);
  expect(autumn).toMatchObject({ visitors: 1, sales: 20, spend: null });
  expect(other).toMatchObject({ covered: false, visitors: 0, seenAt: null, campaigns: [] });
  expect(r.ideas).toEqual([{ url: "https://shop.example/gift", site: "shop.example", path: "/gift", visitors: 1 }]);

  expect((await s.mia.post(`${s.path}/landing-pages/${other.id}/check`)).status).toBe(400);
  expect((await s.mia.del(`${s.path}/landing-pages/${other.id}`)).status).toBe(204);
  expect((await s.mia.patch(`${s.path}/landing-pages/${autumn.id}`, { name: "Autumn" })).status).toBe(200);
  expect((await s.mia.get(`${s.path}/landing-pages`)).body.pages.map((p: any) => p.name)).toEqual(["Spring", "Autumn"]);
});

// n orders on a day, each by someone new who came that day.
async function orders(s: Awaited<ReturnType<typeof setup>>, daysAgo: number, n: number, value = 10) {
  const [src] = await asSystem(h.t.db, (tx) =>
    tx
      .select({ id: sources.id })
      .from(sources)
      .where(and(eq(sources.workspaceId, s.ws), eq(sources.type, "browser"))),
  );
  const at = new Date(now - daysAgo * DAY).toISOString();
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`insert into events (workspace_id, source_id, event_id, received_at, type, name, anonymous_id, order_id, ephemeral, counted, body)
      select ${s.ws}, ${src!.id}, 'x' || gen_random_uuid(), ${at}::timestamptz + make_interval(secs => i), 'track', 'Order Completed', 'v' || gen_random_uuid(), 'n' || gen_random_uuid(), false, true,
        jsonb_build_object('type', 'track', 'event', 'Order Completed', 'properties', jsonb_build_object('value', ${value}::int, 'currency', 'USD'), 'context', jsonb_build_object('page', jsonb_build_object('url', 'https://shop.example/'))) from generate_series(1, ${n}::int) i`),
  );
}

test("B333 a month's goals say how far along they are, in the currency reported in now, and a client sees no cost", async () => {
  const s = await setup();
  await asSystem(h.t.db, (tx) =>
    tx
      .insert(fxRates)
      .values(
        Array.from({ length: 34 }, (_, i) => new Date(now - i * DAY).toISOString().slice(0, 10)).flatMap((day) => [
          { day, currency: "MYR", perEur: "4" },
          { day, currency: "USD", perEur: "1" },
        ]),
      )
      .onConflictDoNothing(),
  );
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  const gone = new Date(now).getUTCDate() - 1;
  // Ten dollars a day so far this month.
  for (let d = 1; d <= gone; d++) await orders(s, d, 1);
  await workOut(h.t.db, s.ws);
  const month = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 0)).getUTCDate();
  const set = await s.mia.put(`${s.path}/goals`, {
    tz: "UTC",
    goals: { sales: 10 * month, orders: 10 * month, order_cost: 5 },
  });
  expect(set.status).toBe(204);
  const goals = async () => (await s.mia.get(`${s.path}/goals`)).body.goals;
  const before = await goals();
  expect(before.map((g: any) => [g.measure, g.now])).toEqual([
    ["sales", 10 * gone],
    ["orders", gone],
    ["order_cost", null],
  ]);
  if (gone >= 3) expect(before.map((g: any) => g.state)).toEqual(["on", "behind", "early"]);
  await s.mia.put(`${s.path}/goals`, { tz: "UTC", goals: { orders: null } });
  await s.mia.put(`${s.path}/settings`, { currency: "MYR" });
  const [sales] = await goals();
  expect(sales.currency).toBe("MYR");
  expect(sales.amount).toBeCloseTo(40 * month, 4);
  expect(sales.now).toBeCloseTo(40 * gone, 4);

  const { url } = (await s.mia.post(`${s.path}/shares`, { name: "Acme" })).body;
  const shared = await h.app.request(`/api/v1/share/${url.split("/").pop()}/goals`);
  expect(((await shared.json()) as any).goals.map((g: any) => g.measure)).toEqual(["sales"]);
});

test("B334 someone is told once when orders fall well under their usual, when an ad brings nothing, and when a goal slips", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  const mails: string[] = [];
  let at = now;
  const check = () =>
    checkAlerts({
      db: h.t.db,
      now: () => new Date(at),
      secretKey: h.secretKey,
      mail: async (_, __, text) => void mails.push(text),
    });
  const rule = (b: object) =>
    s.mia.post(`${s.path}/alert-rules`, { name: "n", tz: "UTC", emails: ["mia@shop.example"], ...b });
  expect((await rule({ kind: "drop", threshold: 5 })).status).toBe(400);
  expect((await rule({ kind: "drop", threshold: 30 })).status).toBe(201);
  // About twenty a day for a month, then seven for three days.
  for (let d = 1; d <= 31; d++) await orders(s, d, d <= 3 ? 7 : 19 + (d % 3));
  await workOut(h.t.db, s.ws);
  await check();
  expect(mails).toHaveLength(1);
  expect(mails[0]).toMatch(
    /^Orders are down 6\d%: 21 in the last 3 days, where (59|60|61) is usual\. Visitors are down 6\d%/,
  );
  // Later that day it isn't worked out again, and the day after it is the same news.
  await check();
  at += DAY;
  await check();
  expect(mails).toHaveLength(1);

  const [src] = await asSystem(h.t.db, (tx) =>
    tx.select({ id: sources.id }).from(sources).where(eq(sources.workspaceId, s.ws)),
  );
  const cost = {
    workspaceId: s.ws,
    sourceId: src!.id,
    clicks: 1,
    impressions: 1,
    channel: "Paid social",
    currency: "USD",
    day: new Date(now - 2 * DAY).toISOString().slice(0, 10),
  };
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values([
      { ...cost, platform: "meta", campaignId: "1", campaign: "Dud", spend: 60 },
      { ...cost, platform: "meta", campaignId: "2", campaign: "Cheap", spend: 20 },
    ]),
  );
  expect((await rule({ kind: "waste", threshold: 50 })).status).toBe(201);
  await check();
  expect(mails[1]).toBe(
    "Dud on Meta cost $60 in the last 7 days and brought no orders. No visit carries its name, so check that its links are tagged.",
  );
  // Another one is news.
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values([{ ...cost, platform: "google", campaignId: "3", campaign: "Dear", spend: 90 }]),
  );
  at += DAY;
  await check();
  expect(mails[2]).toContain("Dear on Google cost $90");
  const open = (await s.mia.get(`${s.path}/alerts`)).body.alerts.filter((a: any) => !a.closedAt);
  expect(open).toHaveLength(2);

  await s.mia.put(`${s.path}/goals`, { tz: "UTC", goals: { orders: 1_000_000 } });
  expect((await rule({ kind: "goal" })).status).toBe(201);
  // Well into the month, whatever day this runs.
  at = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 20);
  await check();
  expect(mails.at(-1)).toMatch(/of 1,000,000 in orders this month\. At this pace it ends at .*, short of your goal\.$/);
});

test("B335 two pages behind one link are compared by what people went on to do, and the better one is kept", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  const made = await s.mia.post(`${s.path}/page-tests`, {
    name: "Spring",
    a: "https://shop.example/a",
    b: "https://shop.example/b",
  });
  expect(made.status).toBe(201);
  const code = made.body.url.split("/l/")[1];
  const list = async () => (await s.mia.get(`${s.path}/page-tests`)).body.tests;
  // It started a while ago.
  await asSystem(h.t.db, (tx) =>
    tx
      .update(pageTests)
      .set({ startedAt: new Date(now - 10 * DAY) })
      .where(eq(pageTests.workspaceId, s.ws)),
  );
  const shown = (arm: string) => `https://shop.example/${arm}?ol_test=${code}.${arm}`;
  await s.visit("one", 5, { url: shown("a") }, [order(20, "t1")]);
  // Saw the other one later, and still counts for the first.
  await s.visit("one", 4, { url: shown("b") }, [order(5, "t2")]);
  await s.visit("two", 5, { url: shown("b") });
  // Bought before they were shown anything.
  await s.visit("three", 6, {}, [order(50, "t3")]);
  await s.visit("three", 5, { url: shown("b") });
  expect(await list()).toMatchObject([
    { state: "early", a: { visitors: 1, did: 1, sales: 25 }, b: { visitors: 2, did: 0, sales: 0 } },
  ]);

  const [link] = (await s.mia.get(`${s.path}/short-links`)).body.links;
  expect((await s.mia.patch(`${s.path}/short-links/${link.id}`, { to: "https://shop.example/c" })).status).toBe(409);
  const [{ id }] = await list();
  expect((await s.mia.del(`${s.path}/page-tests/${id}`)).status).toBe(409);
  expect((await s.mia.post(`${s.path}/page-tests/${id}/end`, { keep: "b" })).status).toBe(204);
  expect(await list()).toMatchObject([{ kept: "b" }]);
  expect((await s.mia.get(`${s.path}/short-links`)).body.links[0].to).toBe("https://shop.example/b");
  expect((await s.mia.del(`${s.path}/page-tests/${id}`)).status).toBe(204);

  const arm = (visitors: number, did: number) => ({ visitors, did, sales: 0 });
  expect(verdict(arm(90, 40), arm(5000, 40)).state).toBe("early");
  expect(verdict(arm(3000, 90), arm(3000, 100)).state).toBe("close");
  expect(verdict(arm(3000, 90), arm(3000, 150)).state).toBe("b");
  expect(verdict(arm(3000, 150), arm(3000, 90)).state).toBe("a");
});

test("B336 these days are put beside the same ones last year, when there are any", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  await orders(s, 2, 3);
  await orders(s, 9, 1);
  await workOut(h.t.db, s.ws);
  expect(await s.performance("days=7&against=year")).toMatchObject({ year: false, previous: null });
  const d = new Date(now);
  const ago = Math.round((now - new Date(d).setUTCFullYear(d.getUTCFullYear() - 1)) / DAY);
  await orders(s, ago + 2, 5);
  // Between the two, and in neither.
  await orders(s, 100, 7);
  await orders(s, ago + 9, 1);
  await workOut(h.t.db, s.ws);
  const year = await s.performance("days=7&against=year");
  expect(year).toMatchObject({
    against: "year",
    year: true,
    totals: { orders: 3, sales: 30, visitors: 3 },
    previous: { orders: 5, sales: 50, visitors: 5 },
  });
  const beside = year.series.find((x: any) => x.orders === 3);
  expect(beside.previous.orders).toBe(5);
  expect(await s.performance("days=7")).toMatchObject({
    against: null,
    totals: { orders: 3 },
    previous: { orders: 1 },
  });
});

test("B337 B338 only a secure site may show a client's link, and a filter is saved for everyone", async () => {
  const s = await setup();
  expect((await s.mia.post(`${s.path}/shares`, { name: "x", site: "http://portal.example" })).status).toBe(400);
  expect(
    (await s.mia.post(`${s.path}/filters`, { name: "Phones", only: { device: "phone", country: "MY" } })).status,
  ).toBe(201);
  expect((await s.mia.post(`${s.path}/filters`, { name: "Bad", only: { password: "x" } })).status).toBe(400);
  const { filters } = (await s.mia.get(`${s.path}/filters`)).body;
  expect(filters).toMatchObject([{ name: "Phones", only: { device: "phone", country: "MY" } }]);
  expect((await s.mia.del(`${s.path}/filters/${filters[0].id}`)).status).toBe(204);
});

test("B353 a click on a ChatGPT ad is a paid visit of ChatGPT's, and a link in its answer isn't", async () => {
  const s = await setup();
  await s.visit(
    "ad",
    2,
    { url: "https://shop.example/?utm_source=chatgpt.com&oppref=op_1", referrer: "https://chatgpt.com/" },
    [order(70, "g1")],
  );
  await s.visit(
    "answer",
    1,
    {
      url: "https://shop.example/?utm_source=chatgpt.com",
      referrer: "https://chatgpt.com/",
      campaign: { source: "chatgpt.com" },
    },
    [order(30, "g2")],
  );
  await s.visit("tagged", 1, { campaign: { source: "openai", medium: "paid", name: "cmpn_1" } }, [order(50, "g3")]);
  const account = await seedSource(h.t.db, "server", [], s.ws, "gpt-costs");
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values({
      workspaceId: s.ws,
      sourceId: account.sourceId,
      platform: "openai",
      channel: "Paid search",
      day: new Date(now - DAY).toISOString().slice(0, 10),
      campaignId: "cmpn_1",
      campaign: "Spring",
      spend: 40,
      currency: "USD",
    }),
  );
  const p = await s.performance();
  expect(Object.fromEntries(p.channels.map((c: any) => [c.channel, c.sales]))).toEqual({
    "Paid search": 120,
    "AI assistants": 30,
  });
  expect(p.spend).toMatchObject({
    total: 40,
    sales: 120,
    campaigns: [{ campaign: "Spring", platform: "openai", sales: 50 }],
  });
});

test("B350 a channel is said to have helped a sale it had a visit in and got no credit for, and never as a share", async () => {
  const s = await setup();
  const by = (source: string, medium: string) => ({ campaign: { source, medium, name: "x" } });
  // Ann saw an ad, read an email and bought after a search ad. Bob came once.
  await s.visit("ann", 6, by("facebook", "paid_social"));
  await s.visit("ann", 5, by("facebook", "paid_social"));
  await s.visit("ann", 4, by("news", "email"));
  await s.visit("ann", 3, {});
  await s.visit("ann", 2, by("google", "cpc"), [order(100, "w1")]);
  await s.visit("bob", 2, by("news", "email"), [order(20, "w2")]);
  const read = async (q = "") => (await s.mia.get(`${s.path}/helped?days=7${q}`)).body;
  expect(await read()).toMatchObject({
    of: 2,
    rows: [
      { channel: "Email", sales: 1 },
      { channel: "Paid social", sales: 1 },
    ],
  });
  expect((await read("&model=first")).rows).toEqual([
    { channel: "Email", sales: 1 },
    { channel: "Paid search", sales: 1 },
  ]);
  // The credited numbers stay whole sales.
  expect((await s.performance()).channels.reduce((n: number, c: any) => n + c.orders, 0)).toBe(2);
});

test("B351 what buyers spend after their first order is told by what brought it, once enough have had the time", async () => {
  const s = await setup();
  const by = (source: string, medium: string) => ({ campaign: { source, medium, name: "x" } });
  for (let i = 0; i < 10; i++) {
    await s.visit(`e${i}`, 50, by("news", "email"), [order(20, `e${i}`)]);
    await s.visit(`e${i}`, 30, {}, [order(60, `e${i}b`)]);
    // Too long after the first to count in its 30 days.
    if (i < 9) await s.visit(`p${i}`, 45, by("google", "cpc"), [order(50, `p${i}`)]);
  }
  const read = async () => (await s.mia.get(`${s.path}/worth?days=30`)).body;
  expect(await read()).toMatchObject({ within: null, rows: [] });
  await s.visit("p9", 45, by("google", "cpc"), [order(50, "p9")]);
  await s.visit("p9", 10, {}, [order(1000, "p9b")]);
  expect(await read()).toEqual({
    currency: "USD",
    within: 30,
    buyers: 20,
    rows: [
      { channel: "Email", buyers: 10, first: 200, later: 600 },
      { channel: "Paid search", buyers: 10, first: 500, later: 0 },
    ],
  });
});

test("B348 B349 each campaign says what was left after the goods and the ads, and how many buyers were new", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  const ad = { campaign: { source: "facebook", medium: "paid_social", name: "spring" } };
  await s.visit("old", 20, {}, [order(10, "n0")]);
  await s.visit("old", 2, ad, [order(100, "n1")]);
  await s.visit("new", 2, ad, [order(60, "n2")]);
  const account = await seedSource(h.t.db, "server", [], s.ws, "meta-costs");
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values({
      workspaceId: s.ws,
      sourceId: account.sourceId,
      platform: "meta",
      channel: "Paid social",
      day: new Date(now - 2 * DAY).toISOString().slice(0, 10),
      campaignId: "1",
      campaign: "spring",
      spend: 50,
      currency: "USD",
    }),
  );
  const read = async (q = "days=7") => await s.performance(q);
  const before = await read();
  expect(before.profit).toEqual({ margin: null, known: false });
  expect(before.spend).toMatchObject({
    made: null,
    fresh: 1,
    campaigns: [{ campaign: "spring", sales: 160, made: null, fresh: 1 }],
  });

  expect((await s.mia.put(`${s.path}/settings`, { margin: 25 })).status).toBe(200);
  const after = await read();
  expect(after.totals).toMatchObject({ sales: 160, made: 40, spend: 50 });
  expect(after.spend).toMatchObject({ made: 40, campaigns: [{ made: 40 }] });

  // An order that says what its goods cost counts by that, whole or by the product.
  await s.visit("third", 1, ad, [
    order(100, "n3", { cost: 30 }),
    order(40, "n4", { products: [{ product_id: "fig", price: 20, quantity: 2, cost: 5 }] }),
  ]);
  expect((await read()).totals.made).toBeCloseTo(40 + 70 + 30);
  // Half given back is half of what was kept given back.
  await s.visit("third", 0.5, {}, [
    { event: "Order Refunded", id: "back", properties: { order_id: "n1", value: 50, currency: "USD" } },
  ]);
  expect((await read()).totals.made).toBeCloseTo(140 - 12.5);

  // A client's link says nothing of it.
  const link = (await s.mia.post(`${s.path}/shares`, { name: "Client", spend: true })).body;
  const shown = (await (
    await h.app.request(`${new URL(link.url).pathname.replace("/s/", "/api/v1/share/")}/performance?days=7`)
  ).json()) as any;
  expect(shown.spend.total).toBe(50);
  expect(shown.profit).toEqual({ margin: null, known: false });
  expect(JSON.stringify(shown)).not.toMatch(/"made":(?!null|0[,}])/);
});

test("B347 what buyers say brought them is set beside what their clicks say, and goes to no tool unless it is named there", async () => {
  const s = await setup();
  const say = (answer: string, of?: string) => ({ event: "Heard About Us", properties: { answer, ...(of && { of }) } });
  await s.visit("a", 3, {}, [order(100, "h1"), say("A podcast", "h1")]);
  await s.visit("b", 2, { campaign: { source: "google", medium: "cpc", name: "brand" } }, [
    order(50, "h2"),
    say("a podcast", "h2"),
  ]);
  await s.visit("c", 2, { campaign: { source: "instagram", medium: "paid_social", name: "reels" } }, [
    order(20, "h3"),
    say("Instagram"),
  ]);
  await s.visit("d", 1, {}, [order(5, "h4")]);
  const r = (await s.mia.get(`${s.path}/heard?days=7`)).body;
  expect(r).toMatchObject({ of: 4, answered: 3, currency: "USD" });
  expect(r.rows[0]).toMatchObject({ answer: expect.stringMatching(/^a podcast$/i), people: 2, sales: 150 });
  expect(r.rows[0].clicks).toEqual(
    expect.arrayContaining([
      { channel: "Direct", people: 1 },
      { channel: "Paid search", people: 1 },
    ]),
  );
  expect(r.rows[1]).toEqual({
    answer: "Instagram",
    people: 1,
    sales: 20,
    clicks: [{ channel: "Paid social", people: 1 }],
  });
  // Narrowed, only what those visits sold is answered for.
  expect((await s.mia.get(`${s.path}/heard?days=7&campaign=brand`)).body).toMatchObject({ of: 1, answered: 1 });

  const quiet = { type: "track", event: "Heard About Us", context: { quiet: true } };
  const hook = { module: "webhook", settings: {}, purposes: [], enabled: true };
  const from = { name: "web", type: "browser" };
  expect(route(hook, catalogue["webhook"], quiet, from)).toEqual({ skip: "not listed" });
  expect(route({ ...hook, events: { "Heard About Us": {} } }, catalogue["webhook"], quiet, from)).toEqual({ rule: {} });
});

test("B354 B355 WhatsApp Business adds the lead by itself, from a code on the site or from an ad that opened the chat", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { kind: "leads", currency: "USD" });
  await s.mia.post(`${s.path}/sources`, { name: "whatsapp", type: "connector", module: "whatsapp" });
  await s.mia.put(`${s.path}/connections/wa`, {
    module: "whatsapp-business",
    secrets: { appSecret: "app-secret", verifyToken: "a-long-word" },
  });
  const made = await s.mia.post(`${s.path}/sources`, {
    name: "chats",
    type: "connector",
    module: "whatsapp-business",
    connection: "wa",
    settings: { told: true },
  });
  expect(made.status).toBe(201);
  await s.mia.put(`${s.path}/connections/costs`, { module: "meta-ads-spend", secrets: { accessToken: "EAAB-token" } });
  await s.mia.post(`${s.path}/sources`, {
    name: "meta-costs",
    type: "connector",
    module: "meta-ads-spend",
    connection: "costs",
    settings: { accountId: "1234567890" },
  });

  let asked = 0;
  const graph = (async (url: string) => {
    asked++;
    expect(String(url)).toContain("/120210000000000000?");
    return new Response(JSON.stringify({ id: "120210000000000000", campaign: { id: "777", name: "Kitchen chats" } }));
  }) as unknown as typeof fetch;
  const ingest = createIngest(h.t.db, { now: () => new Date(now), secretKey: h.secretKey, fetch: graph });
  const at = `/v1/hooks/${made.body.source.id}`;
  // Meta asks the address to prove itself, and only the right word does.
  const hello = (token: string) =>
    ingest.request(`${at}?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${token}`);
  expect((await hello("wrong")).status).toBe(403);
  expect(await (await hello("a-long-word")).text()).toBe("1158201444");

  const send = (messages: object[], secret = "app-secret") => {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "1",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                contacts: [
                  { wa_id: "60123456789", user_id: "MY.1", profile: { name: "Ann Lim" } },
                  { wa_id: "60198765432", user_id: "MY.2", profile: { name: "Bo Tan" } },
                ],
                messages,
              },
            },
          ],
        },
      ],
    });
    return ingest.request(at, {
      method: "POST",
      headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` },
      body,
    });
  };
  const message = (from: string, user: string, id: string, body: string, more: object = {}) => ({
    from,
    from_user_id: user,
    id,
    timestamp: String(Math.floor(now / 1000) - 60),
    type: "text",
    text: { body },
    ...more,
  });
  const run = async () => {
    const versions = new VersionCache(h.t.db);
    await versions.refresh();
    await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date(now) });
  };

  await s.visit(
    "ann",
    1,
    { url: "https://shop.example/kitchens", campaign: { source: "google", medium: "cpc", name: "kitchens" } },
    [{ event: "WhatsApp Opened", id: "tap", properties: { code: "K7P2Q" } }],
  );
  await asSystem(h.t.db, async (tx) => {
    const [p] = await tx
      .insert(profiles)
      .values({ workspaceId: s.ws, createdAt: new Date(now) })
      .returning();
    await tx.insert(identifiers).values({
      workspaceId: s.ws,
      type: "anonymous_id",
      value: "ann",
      profileId: p!.id,
      firstSeen: new Date(now),
      lastSeen: new Date(now),
      eventId: "ann-1",
    });
    await tx
      .update(events)
      .set({ profileId: p!.id })
      .where(and(eq(events.workspaceId, s.ws), eq(events.anonymousId, "ann")));
  });
  await workOut(h.t.db, s.ws);

  expect((await send([message("60123456789", "MY.1", "m1", "Hi (Ref K7P2Q)")], "other")).status).toBe(401);
  // A chat with no code and no ad is nobody's lead.
  expect(await (await send([message("60111111111", "MY.9", "m0", "Your invoice is ready")])).json()).toMatchObject({
    ignored: "no code and no ad in it",
  });
  const referral = {
    source_type: "ad",
    source_id: "120210000000000000",
    source_url: "https://fb.me/x",
    headline: "New kitchens",
    ctwa_clid: "ARAk",
  };
  expect(
    (
      await send([
        message("60123456789", "MY.1", "m1", "Hi (Ref K7P2Q)"),
        message("60198765432", "MY.2", "m2", "How much?", { referral }),
      ])
    ).status,
  ).toBe(200);
  // Meta sends one again, and the marketer adds the first by hand too.
  await send([message("60198765432", "MY.2", "m2", "How much?", { referral })]);
  await run();
  expect(
    (await s.mia.post(`${s.path}/leads/from-chat`, { code: "K7P2Q", email: "ann@shop.example" })).body,
  ).toMatchObject({ had: true });
  await run();

  const check = async () => {
    const { leads } = (await s.mia.get(`${s.path}/leads?days=7`)).body;
    expect(leads.map((l: any) => [l.person?.name, l.person?.phone, l.came?.channel, l.came?.campaign]).sort()).toEqual([
      ["Ann Lim", "+60123456789", "Paid search", "kitchens"],
      ["Bo Tan", "+60198765432", "Paid social", "Kitchen chats"],
    ]);
  };
  await check();
  expect(asked).toBe(1);
  // What people write is kept nowhere.
  const [row] = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from events where workspace_id = ${s.ws} and body::text ilike '%how much%'`,
      ),
    )
  ).rows;
  expect(row!.n).toBe(0);
  // Worked out again from the events, it is the same.
  await workOut(h.t.db, s.ws);
  await check();
  // Only the one an ad brought said yes by writing. Ann's own answer on the site stands.
  const said = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ name: string; granted: boolean }>(
        sql`select t.value #>> '{}' as name, c.granted from profile_consent c join traits t on t.profile_id = c.profile_id and t.name = 'name' where c.workspace_id = ${s.ws} and c.purpose = 'marketing'`,
      ),
    )
  ).rows;
  expect(said).toEqual([{ name: "Bo Tan", granted: true }]);
});

test("B346 a chat is a lead of the visit whose code it carries, once, and nobody who said no is tied to theirs", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { kind: "leads", currency: "USD" });
  const add = (b: object) => s.mia.post(`${s.path}/leads/from-chat`, b);
  const list = async () => (await s.mia.get(`${s.path}/leads?days=7`)).body;
  expect((await list()).codes).toBe(false);
  await s.mia.post(`${s.path}/sources`, { name: "whatsapp", type: "connector", module: "whatsapp" });
  const tap = (code: string) => ({ event: "WhatsApp Opened", id: `tap-${code}`, properties: { code } });
  await s.visit(
    "ann",
    2,
    { url: "https://shop.example/kitchens", campaign: { source: "facebook", medium: "paid_social", name: "kitchens" } },
    [tap("K7P2Q")],
  );
  await s.visit("cat", 1, { campaign: { source: "google", medium: "cpc", name: "brand" } }, [tap("ZZ234")]);
  await asSystem(h.t.db, async (tx) => {
    const [p] = await tx
      .insert(profiles)
      .values({ workspaceId: s.ws, createdAt: new Date(now) })
      .returning();
    await tx.insert(identifiers).values({
      workspaceId: s.ws,
      type: "anonymous_id",
      value: "ann",
      profileId: p!.id,
      firstSeen: new Date(now),
      lastSeen: new Date(now),
      eventId: "ann-1",
    });
    await tx
      .update(events)
      .set({ profileId: p!.id })
      .where(and(eq(events.workspaceId, s.ws), eq(events.anonymousId, "ann")));
    await tx
      .update(events)
      .set({ ephemeral: true })
      .where(and(eq(events.workspaceId, s.ws), eq(events.anonymousId, "cat")));
  });
  await workOut(h.t.db, s.ws);
  const run = async () => {
    const versions = new VersionCache(h.t.db);
    await versions.refresh();
    await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date(now) });
  };
  expect(await list()).toMatchObject({ codes: true, leads: [] });

  expect((await add({ code: "hello there" })).status).toBe(400);
  expect((await add({ code: "K7P2R" })).body.error.message).toBe(
    "no visit has the code K7P2R. Check it against the message. It works for 90 days",
  );
  // The whole message pasted, and typed again in small letters with a name.
  expect((await add({ code: "Hi! I have a question. (Ref K7P2Q)", phone: "+60 12 345 6789" })).status).toBe(201);
  await run();
  expect((await add({ code: "k7p2q", name: "Ann Lim" })).body).toMatchObject({ had: true });
  await run();
  const after = await list();
  expect(after.leads).toHaveLength(1);
  expect(after.leads[0]).toMatchObject({
    came: { channel: "Paid social", campaign: "kitchens", page: "/kitchens" },
    person: { name: "Ann Lim", phone: "+60123456789" },
    said: [
      ["code", "K7P2Q"],
      ["form", "WhatsApp"],
    ],
  });

  // Cat said no. The lead counts, with nothing of the visit on it.
  expect((await add({ code: "ZZ234" })).status).toBe(400);
  expect((await add({ code: "ZZ234", email: "cat@shop.example" })).body).toMatchObject({ followed: false });
  await run();
  const cat = (await list()).leads.find((l: any) => l.person?.email === "cat@shop.example");
  expect(cat.came).toBeNull();
  const [kept] = await asSystem(h.t.db, (tx) =>
    tx
      .select({ body: events.body, anon: events.anonymousId })
      .from(events)
      .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, cat.eventId))),
  );
  expect(kept!.anon).toBeNull();
  expect(kept!.body).not.toHaveProperty("context.page");
});

test("B339 a lead marked as good or won counts and is told on after five minutes, and one taken back counts no more", async () => {
  const s = await setup();
  await s.mia.put(`${s.path}/settings`, { kind: "leads", currency: "USD" });
  const lead = (id: string, more = {}) => ({
    event: "Lead Created",
    id,
    properties: { service: "Whitening", ...more },
  });
  await s.visit(
    "ann",
    3,
    { url: "https://shop.example/teeth", campaign: { source: "facebook", medium: "paid_social", name: "smile" } },
    [lead("L1")],
  );
  await s.visit("bob", 2, {}, [lead("L2")]);
  await s.visit("cat", 1, {}, [lead("L3")]);
  // Ann and Bob allowed an id, so they are people here. Cat didn't.
  for (const who of ["ann", "bob"])
    await asSystem(h.t.db, async (tx) => {
      const [p] = await tx
        .insert(profiles)
        .values({ workspaceId: s.ws, createdAt: new Date(now) })
        .returning();
      await tx.insert(identifiers).values({
        workspaceId: s.ws,
        type: "anonymous_id",
        value: who,
        profileId: p!.id,
        firstSeen: new Date(now),
        lastSeen: new Date(now),
        eventId: `${who}-1`,
      });
      await tx
        .update(events)
        .set({ profileId: p!.id })
        .where(and(eq(events.workspaceId, s.ws), eq(events.anonymousId, who)));
    });
  await asSystem(h.t.db, (tx) =>
    tx
      .update(events)
      .set({ ephemeral: true })
      .where(and(eq(events.workspaceId, s.ws), eq(events.anonymousId, "cat"))),
  );
  await workOut(h.t.db, s.ws);
  const list = async (q = "") => (await s.mia.get(`${s.path}/leads?days=7${q}`)).body;
  const first = await list();
  expect(first.counts).toEqual({ new: 3, good: 0, bad: 0, won: 0 });
  expect(first.leads.map((l: any) => [l.eventId, l.status, l.came?.channel, l.came?.campaign])).toEqual([
    ["L3", "new", undefined, undefined],
    ["L2", "new", "Direct", null],
    ["L1", "new", "Paid social", "smile"],
  ]);
  expect(first.leads[0].said).toEqual([["service", "Whitening"]]);

  const mark = (id: string, b: object) => s.mia.post(`${s.path}/leads/${id}`, b);
  expect((await mark("L1", { status: "won", value: 500 })).status).toBe(400);
  expect((await mark("nobody", { status: "good" })).status).toBe(404);
  expect((await mark("L1", { status: "won", value: 500, currency: "USD" })).status).toBe(200);
  expect((await mark("L2", { status: "good" })).status).toBe(200);
  expect((await mark("L3", { status: "bad" })).status).toBe(200);
  // A slip, put right before anyone is told.
  await mark("L2", { status: "won", value: 9, currency: "USD" });
  await mark("L2", { status: "good" });
  let at = now;
  const run = async () => {
    await sendMarks({ db: h.t.db, now: () => new Date(at) });
    const versions = new VersionCache(h.t.db);
    await versions.refresh();
    await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date(at) });
  };
  await run();
  expect((await s.performance("days=7&view=leads")).totals).toMatchObject({ orders: 3, qualified: 0, won: 0 });
  at += 6 * 60_000;
  await run();
  await run();
  const told = async () =>
    (
      await asSystem(h.t.db, (tx) =>
        tx
          .select({ name: events.name, body: events.body })
          .from(events)
          .where(and(eq(events.workspaceId, s.ws), sql`${events.name} in ('Deal Won', 'Lead Qualified')`)),
      )
    )
      .map((e) => [e.name, (e.body as any).properties.value ?? null])
      .sort();
  expect(await told()).toEqual([
    ["Deal Won", 500],
    ["Lead Qualified", null],
  ]);
  const ahead = `from=${new Date(now - 6 * DAY).toISOString().slice(0, 10)}&to=${new Date(now).toISOString().slice(0, 10)}`;
  const totals = async () => (await s.performance(`${ahead}&view=leads`)).totals;
  skew = at - now;
  expect(await totals()).toMatchObject({ orders: 3, qualified: 1, won: 1, sales: 500 });
  // The sale is the ad's, as the lead was.
  expect((await s.performance(`${ahead}&view=leads`)).campaigns[0]).toMatchObject({
    campaign: "smile",
    won: 1,
    sales: 500,
  });

  // Taken back: out of the numbers, and marked again it is told only once.
  await mark("L2", { status: "bad" });
  expect(await totals()).toMatchObject({ qualified: 0, won: 1 });
  await mark("L2", { status: "good" });
  at += 6 * 60_000;
  skew = at - now;
  await run();
  expect(await totals()).toMatchObject({ qualified: 1 });
  expect(await told()).toHaveLength(2);
  await mark("L3", { status: "won", value: 20, currency: "USD" });
  at += 6 * 60_000;
  skew = at - now;
  await run();
  expect(await totals()).toMatchObject({ won: 2, sales: 520 });
  expect(await asSystem(h.t.db, (tx) => tx.$count(profiles, eq(profiles.workspaceId, s.ws)))).toBe(2);
  await mark("L3", { status: "bad" });
  expect((await list("&status=bad")).leads.map((l: any) => l.eventId)).toEqual(["L3"]);
  skew = 0;
});

test("B319 B321 any whole days can be asked for, where the viewer is, and who is here now", async () => {
  const s = await setup();
  await s.visit("v1", 3, {}, [order(100, "d1")]);
  await s.visit("v2", 1, {}, [order(10, "d2")]);
  const day = (n: number) => new Date(now - n * DAY).toISOString().slice(0, 10);
  const asked = async (from: number, to: number) => {
    const p = await s.performance(`from=${day(from)}&to=${day(to)}`);
    return [p.from, p.to, p.days, p.series.length, p.totals.sales];
  };
  expect(await asked(3, 3)).toEqual([day(3), day(3), 1, 1, 100]);
  expect(await asked(3, 1)).toEqual([day(3), day(1), 3, 3, 110]);
  // Up to now, when it ends today or later.
  expect((await s.performance(`from=${day(1)}&to=${day(0)}`)).totals.sales).toBe(10);
  for (const q of [`from=${day(1)}&to=${day(3)}`, "from=yesterday&to=today", "from=2020-01-01&to=2026-01-01"])
    expect((await s.mia.get(`${s.path}/performance?${q}`)).status, q).toBe(400);
  expect((await s.mia.get(`${s.path}/here`)).body.people).toBe(0);
  await s.visit("v3", 1 / 1440, { url: "https://shop.example/figs" });
  expect((await s.mia.get(`${s.path}/here`)).body).toMatchObject({
    people: 1,
    pages: [{ name: "/figs", people: 1 }],
    channels: [{ name: "Direct", people: 1 }],
  });
});

test("B324 first orders are told from later ones, and who comes back is counted once their time is up", async () => {
  const s = await setup();
  await s.visit("r1", 80, {}, [order(100, "r1a")]);
  await s.visit("r1", 60, {}, [order(50, "r1b")]);
  await s.visit("r1", 2, {}, [order(30, "r1c")]);
  await s.visit("r2", 70, {}, [order(10, "r2a")]);
  await s.visit("r3", 3, { campaign: { source: "news", medium: "email", name: "may" } }, [order(7, "r3a")]);
  await s.visit("r3", 1, { campaign: { source: "news", medium: "email", name: "may" } }, [order(5, "r3b")]);
  const get = async (q: string) => (await s.mia.get(`${s.path}/returning?${q}`)).body;
  const r = await get("days=7");
  expect([r.first, r.again, r.unknown]).toEqual([
    { people: 1, orders: 1, sales: 7 },
    { people: 2, orders: 2, sales: 35 },
    { people: 0, orders: 0, sales: 0 },
  ]);
  expect(r.within).toEqual([
    { days: 30, of: 2, came: 1 },
    { days: 60, of: 2, came: 1 },
  ]);
  expect(r.typical).toBeCloseTo(11, 0);
  // Narrowed, it is still their first order ever that counts as first.
  const mail = await get("days=7&channel=Email");
  expect([mail.first.sales, mail.again.sales]).toEqual([7, 5]);
  expect((await get("days=7&channel=Direct")).again.sales).toBe(30);
});

test("B327 visits and orders fall on the day and hour it was where the viewer is", async () => {
  const s = await setup();
  await s.visit("t1", 2, { campaign: { source: "news", medium: "email", name: "may" } }, [order(100, "t1")]);
  await s.visit("t2", 2, {});
  const slot = (tz: string) => {
    const at = new Date(now - 2 * DAY);
    const hour = Number(
      new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: tz }).format(at),
    );
    return {
      day:
        ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(
          new Intl.DateTimeFormat("en", { weekday: "short", timeZone: tz }).format(at),
        ) + 1,
      hour,
    };
  };
  const get = async (q: string) => (await s.mia.get(`${s.path}/times?days=7&${q}`)).body.hours;
  const total = (hs: any[]) => hs.reduce((n, h) => [n[0] + h.visits, n[1] + h.orders, n[2] + h.sales], [0, 0, 0]);
  for (const tz of ["UTC", "Asia/Kuala_Lumpur"]) {
    const hs = await get(`tz=${tz}`);
    expect(total(hs)).toEqual([2, 1, 100]);
    expect(hs.find((h: any) => h.visits)).toMatchObject(slot(tz));
  }
  expect(total(await get("channel=Email"))).toEqual([1, 1, 100]);
  expect(total(await get("channel=Direct"))).toEqual([1, 0, 0]);
});
