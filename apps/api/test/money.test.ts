import { randomUUID } from "node:crypto";
import { adCosts, asSystem, events, fxRates } from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, seedSource, via } from "@olanva/testkit";
import { deliverDue, evaluateAudiences, refreshRates, routeBatch, VersionCache } from "@olanva/worker";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { harness } from "./harness.js";
import { DAY } from "./shop.js";

let h: Awaited<ReturnType<typeof harness>>;
// Noon tomorrow, so days fall the same whenever this runs.
const now = Math.floor(Date.now() / DAY) * DAY + 1.5 * DAY;
const day = (ago: number) => new Date(now - ago * DAY).toISOString().slice(0, 10);

// A euro buys these, from the day before the sales of 2 days ago. On their own day it bought twice as many
// dollars, which the bank said only that afternoon, so it must change nothing. Roubles stopped
// years ago, and nobody lists dong.
beforeAll(async () => {
  h = await harness(() => new Date(now));
  await asSystem(h.t.db, (tx) =>
    tx.insert(fxRates).values([
      ...[
        ["USD", "1.10"],
        ["GBP", "0.88"],
        ["MYR", "4.40"],
        ["JPY", "176"],
      ].map(([currency, perEur]) => ({ currency: currency!, day: day(3), perEur: perEur! })),
      { currency: "USD", day: day(2), perEur: "2.20" },
      { currency: "GBP", day: day(2), perEur: "0.88" },
      { currency: "RUB", day: day(1700), perEur: "117.2" },
    ]),
  );
});
afterAll(() => h.close());

async function shop(config: object = {}) {
  const w = await h.workspace({ mia: { role: "owner" }, max: { role: "marketer" } });
  const mia = w.users.mia!;
  // Something to publish, so events route.
  expect(
    (await mia.put(`${w.path}/draft`, { config: { v: 1, plan: { "*": { unplanned: "allow" } }, ...config } })).status,
  ).toBe(200);
  expect((await mia.post(`${w.path}/publish`)).status).toBe(200);
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const till = await seedSource(h.t.db, "server", [], w.ws, "till");
  const versions = new VersionCache(h.t.db);
  const deps = async () => (
    await versions.refresh(),
    { db: h.t.db, versions, catalogue, now: () => new Date(now + 2000), secretKey: h.secretKey }
  );
  const consent = { purposes: ["analytics", "marketing"], signals: { answered: true } };
  // An event a day or more ago, from the site or the till.
  const sent = async (
    from: "web" | "till",
    ago: number,
    id: string,
    userId: string,
    properties: object,
    event = "Order Completed",
    traits?: object,
  ) => {
    const src = from === "web" ? web : till;
    const headers =
      from === "web"
        ? { origin: "https://shop.example" }
        : { authorization: `Basic ${btoa(`${till.writeKey}:${till.secret}`)}` };
    const body = {
      type: "track",
      event,
      messageId: id,
      userId,
      timestamp: new Date(now - ago * DAY).toISOString(),
      properties,
      context: { consent, ...(traits && { traits }) },
    };
    expect(
      (
        await createIngest(h.t.db, { now: () => new Date(now + 1000) }).request("/v1/batch", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...(from === "web" && { writeKey: web.writeKey }), batch: [body] }),
        })
      ).status,
    ).toBe(200);
    while ((await routeBatch(await deps())) > 0);
    await asSystem(h.t.db, (tx) =>
      tx
        .update(events)
        .set({ receivedAt: new Date(now - ago * DAY) })
        .where(and(eq(events.workspaceId, w.ws), eq(events.eventId, id), eq(events.sourceId, src.sourceId))),
    );
  };
  const performance = async (q = "days=7") => (await mia.get(`${w.path}/performance?${q}`)).body;
  const money = async () => (await mia.get(`${w.path}/money`)).body;
  return { ...w, mia, web, till, sent, performance, money, deps };
}

test("B265 every sale counts in the currency the workspace reports in, at the last rate before its day, and one without a rate is named and not added", async () => {
  const s = await shop();
  await s.sent("till", 2, "o1", "a", { value: 100, currency: "USD" });
  await s.sent("till", 2, "o2", "b", { value: 88, currency: "gbp " });
  await s.sent("till", 2, "o3", "c", { value: 44, currency: "MYR" });
  await s.sent("till", 2, "o4", "d", { value: 250_000, currency: "VND" });
  await s.sent("till", 2, "o5", "e", { value: 9000, currency: "RUB" });
  // The page showed 100 dollars and the server charged 440 ringgit. It is one order, of 440 ringgit.
  const twice = randomUUID();
  await s.sent("web", 2, twice, "f", { value: 100, currency: "USD" });
  await s.sent("till", 2, twice, "f", { value: 440, currency: "MYR" });
  expect((await s.mia.put(`${s.path}/settings`, { currency: "usd" })).status).toBe(200);

  // 100 + 88 / 0.88 * 1.10 + 44 / 4.40 * 1.10 + 440 / 4.40 * 1.10
  const p = await s.performance();
  expect(p).toMatchObject({ currency: "USD", chosen: true, bare: 0, blank: 0 });
  expect(p.totals).toMatchObject({ orders: 6 });
  expect(p.totals.sales).toBeCloseTo(100 + 110 + 11 + 110, 6);
  expect(p.series.reduce((n: number, d: { sales: number }) => n + d.sales, 0)).toBeCloseTo(331, 6);
  const paid = Object.fromEntries(p.paid.map((x: any) => [x.currency, x]));
  expect(paid.MYR).toMatchObject({ orders: 2, amount: 484 });
  expect(paid.MYR.value).toBeCloseTo(121, 6);
  expect(paid.VND).toEqual({ currency: "VND", orders: 1, amount: 250_000, value: null });
  expect(paid.RUB).toEqual({ currency: "RUB", orders: 1, amount: 9000, value: null });

  // In euros the same sales are worth what they were that day, and nothing about them changed.
  expect((await s.mia.put(`${s.path}/settings`, { currency: "EUR" })).status).toBe(200);
  expect((await s.performance()).totals.sales).toBeCloseTo(331 / 1.1, 6);

  // A rate of the workspace's own fills the gap. Changing it later leaves the days before alone.
  expect((await s.users.max!.put(`${s.path}/money/rates/VND`, { worth: 0.00004 })).status).toBe(403);
  expect((await s.mia.put(`${s.path}/money/rates/VND`, { worth: 0.00004 })).status).toBe(200);
  expect((await s.performance()).totals.sales).toBeCloseTo(331 / 1.1 + 10, 6);
  await s.mia.put(`${s.path}/money/rates/VND`, { worth: 0.00008 });
  expect((await s.performance()).totals.sales).toBeCloseTo(331 / 1.1 + 10, 6);
  await s.mia.put(`${s.path}/money/rates/VND`, { worth: 0.00008, always: true });
  expect((await s.performance()).totals.sales).toBeCloseTo(331 / 1.1 + 20, 6);
  expect((await s.mia.put(`${s.path}/settings`, { currency: "DOLLARS" })).status).toBe(400);
});

test("B265 until a currency is chosen the one paid in most is used whatever the days, and an order with none is never read as another when it changes", async () => {
  const s = await shop();
  // Dollars most of all, though this week only pounds.
  for (const n of [1, 2, 3]) await s.sent("till", 20, `u${n}`, "a", { value: 10, currency: "USD" });
  await s.sent("till", 2, "g1", "b", { value: 88, currency: "GBP" });
  await s.sent("till", 2, "bare", "c", { value: 50 });
  await s.sent("till", 2, "blank", "c", {});
  expect(await s.performance()).toMatchObject({
    currency: "USD",
    chosen: false,
    bare: 1,
    blank: 1,
    totals: { orders: 3 },
  });
  expect((await s.performance()).totals.sales).toBeCloseTo(160, 6);
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });

  const refused = await s.mia.put(`${s.path}/settings`, { currency: "EUR" });
  expect(refused.status).toBe(409);
  expect(refused.body.error.message).toBe(
    "1 order from till came with no currency. Say what it charges in first, or they would be read as EUR",
  );
  expect((await s.money()).sources.find((x: any) => x.name === "till")).toMatchObject({ currency: null, silent: 1 });
  const id = s.till.sourceId;
  expect((await s.mia.patch(`${s.path}/sources/${id}`, { currency: "MYR" })).status).toBe(200);
  // 50 ringgit is 12.50 dollars.
  expect((await s.performance()).totals.sales).toBeCloseTo(122.5, 6);
  expect((await s.mia.put(`${s.path}/settings`, { currency: "EUR" })).status).toBe(200);
  expect((await s.performance()).totals.sales).toBeCloseTo(122.5 / 1.1, 6);
});

test("B265 ad costs in two currencies are both counted, against sales in a third", async () => {
  const s = await shop();
  await s.sent("till", 2, "o1", "a", { value: 440, currency: "MYR" });
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  const cost = { workspaceId: s.ws, sourceId: s.till.sourceId, day: day(2), clicks: 1, impressions: 1 };
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values([
      {
        ...cost,
        campaignId: "1",
        campaign: "Search",
        platform: "google",
        channel: "Paid search",
        spend: 110,
        currency: "USD",
      },
      {
        ...cost,
        campaignId: "2",
        campaign: "Social",
        platform: "meta",
        channel: "Paid social",
        spend: 100,
        currency: "EUR",
      },
      {
        ...cost,
        campaignId: "3",
        campaign: "Hanoi",
        platform: "meta",
        channel: "Paid social",
        spend: 90_000,
        currency: "VND",
      },
    ]),
  );
  const { spend } = await s.performance();
  expect(spend).toMatchObject({ currency: "USD", left: [{ currency: "VND", amount: 90_000 }] });
  expect(spend.total).toBeCloseTo(220, 6);
  expect(spend.campaigns.map((x: any) => x.campaign).sort()).toEqual(["Search", "Social"]);
});

test("B265 an audience's amount keeps its currency, whatever each order was paid in and whatever is reported in", async () => {
  const over = (currency?: string) => ({
    event: "Order Completed",
    days: 30,
    valueSum: { over: 150, ...(currency && { currency }) },
  });
  const s = await shop({
    audiences: {
      big: { name: "Big spenders", rule: over("USD"), destinations: [] },
      loose: { name: "Loose", rule: over(), destinations: [] },
    },
  });
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  // 16,000 yen is 100 dollars. 150 yen is not 150 of them.
  await s.sent("till", 2, "y1", "yen", { value: 16_000, currency: "JPY" });
  await s.sent("till", 2, "e1", "euro", { value: 140, currency: "EUR" });
  await s.sent("till", 2, "m1", "mixed", { value: 100, currency: "USD" });
  await s.sent("till", 2, "m2", "mixed", { value: 44, currency: "GBP" });
  const members = async (key: string) => {
    await asSystem(h.t.db, (tx) =>
      tx.execute(sql`update audience_state set evaluated_at = null where workspace_id = ${s.ws}`),
    );
    await evaluateAudiences(await s.deps());
    return (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ v: string }>(
          sql`select i.value as v from audience_members m join identifiers i on i.profile_id = m.profile_id and i.type = 'user_id' where m.workspace_id = ${s.ws} and m.audience = ${key} and m.left_at is null order by 1`,
        ),
      )
    ).rows.map((r) => r.v);
  };
  // 140 euros is 154 dollars. 100 dollars and 44 pounds are 155.
  expect(await members("big")).toEqual(["euro", "mixed"]);
  expect((await s.money()).audiences).toEqual(["Loose"]);
  await s.mia.put(`${s.path}/settings`, { currency: "JPY" });
  expect(await members("big")).toEqual(["euro", "mixed"]);
  expect(await members("loose")).toEqual(["euro", "mixed", "yen"]);

  const found = (await s.mia.get(`${s.path}/profiles?user_id=mixed`)).body;
  const r = await s.mia.get(`${s.path}/profiles/${found.profile.id}/activity`);
  const { counts, currency } = r.body;
  expect(currency).toBe("JPY");
  expect(counts.find((x: any) => x.event === "Order Completed").value).toBeCloseTo(155 * 160, 4);
});

test("B265 an ad tool gets what was paid, never changed, and a missing currency only as its source said, never what is reported in", async () => {
  const vendor = await fakeVendor();
  try {
    const s = await shop();
    await s.mia.put(`${s.path}/connections/meta`, { module: "meta", secrets: { accessToken: "EAAB".padEnd(30, "x") } });
    await s.mia.put(`${s.path}/draft`, {
      config: {
        v: 1,
        destinations: {
          meta: { module: "meta", connection: "meta", settings: { pixelId: "1234567890" }, purposes: ["marketing"] },
        },
      },
    });
    expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
    await s.mia.put(`${s.path}/settings`, { currency: "USD" });
    const deliver = async () => {
      vendor.requests.length = 0;
      await deliverDue({ ...(await s.deps()), fetch: via(vendor) });
      return vendor.requests.flatMap((r) => r.body.data).map((e) => [e.custom_data.value, e.custom_data.currency]);
    };
    const buy = (id: string, properties: object) =>
      s.sent("till", 1, id, "ann", properties, "Order Completed", { email: "ann@shop.example" });
    await buy("p1", { value: 440, currency: "MYR" });
    await buy("p2", { value: 100 });
    expect(await deliver()).toEqual([[440, "MYR"]]);
    const [cell] = (await s.mia.get(`${s.path}/reach`)).body.cells;
    expect(cell).toMatchObject({
      sent: 1,
      failed: 1,
      problem: { message: expect.stringContaining("a purchase needs a value and a currency") },
    });

    await s.mia.patch(`${s.path}/sources/${s.till.sourceId}`, { currency: "MYR" });
    await buy("p3", { value: 100 });
    await buy("p4", { value: 20, currency: "SGD" });
    expect((await deliver()).sort()).toEqual([
      [100, "MYR"],
      [20, "SGD"],
    ]);
    // The event itself stays as it was sent.
    const kept = await asSystem(h.t.db, (tx) =>
      tx
        .select({ body: events.body })
        .from(events)
        .where(and(eq(events.workspaceId, s.ws), eq(events.eventId, "p3"))),
    );
    expect((kept[0]!.body as any).properties).toEqual({ value: 100 });
  } finally {
    await vendor.close();
  }
});

test("B269 money given back comes off sales on the day it is, from what brought the order, at the order's own rate, and never more than was paid", async () => {
  const s = await shop({
    audiences: {
      big: {
        name: "Kept 100",
        rule: { event: "Order Completed", days: 30, valueSum: { over: 100, currency: "USD" } },
        destinations: [],
      },
    },
  });
  await s.mia.put(`${s.path}/settings`, { currency: "USD" });
  // Bought 10 days ago for 88 pounds, or 110 dollars had there been a rate. Rates start 3 days ago here.
  await asSystem(h.t.db, (tx) =>
    tx
      .insert(fxRates)
      .values([
        { currency: "USD", day: day(12), perEur: "1.10" },
        { currency: "GBP", day: day(12), perEur: "0.88" },
      ])
      .onConflictDoNothing(),
  );
  await s.sent("till", 10, "s1", "ann", { order_id: "A", value: 88, currency: "GBP" });
  await s.sent("till", 2, "s2", "ann", { order_id: "B", value: 150, currency: "USD" });
  await s.sent("till", 2, "s3", "bob", { order_id: "C", value: 120, currency: "USD" });
  await s.sent("till", 2, "s4", "cat", { order_id: "V", value: 250_000, currency: "VND" });
  expect((await s.performance()).totals).toMatchObject({ sales: 270, orders: 2 + 1 });

  // The whole of A, with no amount said. Half of B, then the shop says 100 more, though 75 is left.
  await s.sent("till", 1, "r1", "ann", { order_id: "A" }, "Order Refunded");
  await s.sent("till", 1, "r2", "ann", { order_id: "B", value: 75, currency: "USD" }, "Order Refunded");
  await s.sent("till", 1, "r3", "ann", { order_id: "B", value: -100, currency: "USD" }, "Order Refunded");
  // Part of the dong nobody has a rate for takes nothing off, and one for no order known is taken off.
  await s.sent("till", 1, "r4", "cat", { order_id: "V", value: 1000, currency: "VND" }, "Order Refunded");
  await s.sent("till", 1, "r5", "eve", { order_id: "long-gone", value: 5, currency: "USD" }, "Order Refunded");
  const week = await s.performance();
  // 150 + 120 - 110 - 75 - 75 - 5, and still three orders.
  expect(week.totals.sales).toBeCloseTo(5, 6);
  expect(week.totals.orders).toBe(3);
  expect(week.refunds.count).toBe(4);
  expect(week.refunds.amount).toBeCloseTo(265, 6);
  const on = Object.fromEntries(week.series.map((d: any) => [d.day, d.sales]));
  expect(on[day(2)]).toBeCloseTo(270, 6);
  expect(on[day(1)]).toBeCloseTo(-265, 6);
  // Every channel adds up to the total.
  expect(week.channels.reduce((n: number, c: any) => n + c.sales, 0)).toBeCloseTo(5, 6);
  // Over the month the pounds came and went, and leave nothing.
  expect((await s.performance("days=30")).totals.sales).toBeCloseTo(110 + 270 - 265, 6);

  await evaluateAudiences(await s.deps());
  const kept = await asSystem(h.t.db, (tx) =>
    tx.execute<{ v: string }>(
      sql`select i.value as v from audience_members m join identifiers i on i.profile_id = m.profile_id and i.type = 'user_id' where m.workspace_id = ${s.ws} and m.left_at is null`,
    ),
  );
  expect(kept.rows.map((r) => r.v)).toEqual(["bob"]);
});

test("B266 the central bank's daily rates are added as they come, and one already used never changes", async () => {
  const file = (usd: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube><Cube time="${day(0)}"><Cube currency="USD" rate="${usd}"/><Cube currency="NOK" rate="10.6535"/></Cube><Cube time="${day(40)}"><Cube currency="NOK" rate="11"/><Cube currency="BGN" rate="N/A"/></Cube><Cube time="1999-01-04"><Cube currency="USD" rate="1.1789"/></Cube></Cube></gesmes:Envelope>`;
  const asked: string[] = [];
  const answers = [file("1.0707"), file("9.9999")];
  const fetch = async (url: unknown) => (asked.push(String(url)), new Response(answers.shift()));
  const deps = { db: h.t.db, now: () => new Date(now), fetch: fetch as typeof globalThis.fetch };
  expect(await refreshRates(deps)).toBe(3);
  expect(await refreshRates(deps)).toBe(0);
  const [today] = await asSystem(h.t.db, (tx) =>
    tx
      .select()
      .from(fxRates)
      .where(and(eq(fxRates.currency, "USD"), eq(fxRates.day, day(0)))),
  );
  expect(today!.perEur).toBe("1.0707");
  expect(await refreshRates({ ...deps, url: "off" })).toBe(0);
  expect(asked).toHaveLength(2);
  await expect(
    refreshRates({ ...deps, fetch: (async () => new Response("<html>down</html>")) as typeof globalThis.fetch }),
  ).rejects.toThrow("had none to read");
});
