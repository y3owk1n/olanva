import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/catalogue";
import { asSystem } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, seedSource, via } from "@olanva/testkit";
import { deliverDue, routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
const clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
});
afterAll(async () => {
  await h.close();
});

async function route() {
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  while ((await routeBatch({ db: h.t.db, versions, catalogue, now: () => clock })) > 0);
}
const queued = async (ws: string) =>
  (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from ingest_queue where workspace_id = ${ws}`),
    )
  ).rows[0]!.n;

test("B188 a CSV import previews its first 100 rows with their issues and imports only once confirmed", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  // The plan expects a number for total.
  await mia.put(`${path}/draft`, {
    config: {
      v: 1,
      plan: { "Order Completed": { properties: { type: "object", properties: { total: { type: "number" } } } } },
    },
  });
  expect((await mia.post(`${path}/publish`)).status).toBe(200);
  const lines = ["Order Id,Email,Total,When,Note"];
  for (let i = 0; i < 150; i++)
    lines.push(
      `o-${i},p${i}@shop.example,${i === 3 ? "lots" : i},2026-12-0${(i % 9) + 1}T10:00:00Z,"says ""hi"", twice"`,
    );
  lines[5] = "o-4,not-an-email,4,2026-12-01T10:00:00Z,x";
  const spec = {
    type: "track",
    event: "Order Completed",
    columns: { "Order Id": "id", Email: "email", Total: "property.total", When: "timestamp", Note: "property.note" },
    basis: { kind: "contract", purposes: ["analytics"] },
  };
  const csv = lines.join("\r\n");

  const preview = await mia.post(`${path}/imports/preview`, { csv, spec });
  expect(preview.status).toBe(200);
  expect(preview.body).toMatchObject({
    columns: ["Order Id", "Email", "Total", "When", "Note"],
    total: 150,
    blocked: 1,
  });
  expect(preview.body.rows).toHaveLength(100);
  expect(preview.body.rows[0]).toMatchObject({
    line: 2,
    event: {
      type: "track",
      event: "Order Completed",
      dedupKey: "o-0",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { total: 0, note: 'says "hi", twice' },
      context: { traits: { email: "p0@shop.example" } },
    },
    issues: [],
  });
  expect(preview.body.rows[4].issues).toEqual([{ column: "Email", message: '"not-an-email" is not an email address' }]);
  expect(preview.body.rows[4].event).toBeNull();
  expect(preview.body.rows[3].issues.map((i: any) => i.message).join()).toMatch(/total/);
  expect(await queued(ws)).toBe(0);

  expect((await mia.post(`${path}/imports`, { csv, spec })).status).toBe(400);
  expect(await queued(ws)).toBe(0);
  const done = await mia.post(`${path}/imports`, { csv, spec, confirmed: true, file: "orders.csv" });
  expect(done.status).toBe(200);
  expect(done.body).toMatchObject({ imported: 149, skipped: 1, problems: [{ line: 6 }] });
  expect(await queued(ws)).toBe(149);
  // The same file again makes the same event ids, which the collector drops (B7).
  await mia.post(`${path}/imports`, { csv, spec, confirmed: true });
  expect(await queued(ws)).toBe(149);
});

test("B270 a file's amounts and dates are read as its whole column writes them, and a day that could be two is asked about", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const spec = (more: object = {}) => ({
    type: "track",
    event: "Order Completed",
    columns: { E: "email", A: "amount", D: "timestamp" },
    basis: { kind: "contract", purposes: ["analytics"] },
    ...more,
  });
  const file = (rows: [amount: string, date: string][]) =>
    ["E,A,D", ...rows.map(([a, d], i) => `p${i}@shop.example,"${a}","${d}"`)].join("\n");
  const see = async (rows: [string, string][], more = {}) =>
    (await mia.post(`${path}/imports/preview`, { csv: file(rows), spec: spec(more) })).body;
  const got = (p: any) =>
    p.rows.map((r: any) =>
      r.event ? [r.event.properties.value, r.event.timestamp.slice(0, 16)] : r.issues[0].message,
    );

  // Written the American way, with more decimals than cents, a minus and a time.
  const us = await see([
    ["120.0000", "12/31/2026 1:05 PM"],
    ["$1,200", "03/04/2026"],
    ["1,234,567.5", "Dec 1, 2026"],
    ["(12.3456)", "2026-12-01"],
    ["19.918", "2026-12-01 09:30"],
    ["twelve", "2026-12-01"],
    ["5", "02/30/2026"],
  ]);
  expect(us.ask).toBeNull();
  expect(got(us)).toEqual([
    [120, "2026-12-31T13:05"],
    [1200, "2026-03-04T00:00"],
    [1234567.5, "2026-12-01T00:00"],
    [-12.3456, "2026-12-01T00:00"],
    [19.918, "2026-12-01T09:30"],
    '"twelve" is not an amount',
    '"02/30/2026" is not a date and time',
  ]);
  // The European way. The second amount and the second date read right only because of the first.
  const eu = await see([
    ["12,50", "31/12/2026"],
    ["1.200", "03/04/2026"],
    ["1.234,56 EUR", "3.4.2026"],
    ["1 200,5", "1/2/26"],
  ]);
  expect(got(eu)).toEqual([
    [12.5, "2026-12-31T00:00"],
    [1200, "2026-04-03T00:00"],
    [1234.56, "2026-04-03T00:00"],
    [1200.5, "2026-02-01T00:00"],
  ]);

  // Nothing settles this one, so it waits for a person.
  const either: [string, string][] = [
    ["10", "03/04/2026"],
    ["10", "05/05/2026"],
  ];
  expect((await see(either)).ask).toBe("03/04/2026");
  const refused = await mia.post(`${path}/imports`, { csv: file(either), spec: spec(), confirmed: true });
  expect([refused.status, refused.body.error.message]).toEqual([
    400,
    "03/04/2026 could be two days. Say whether the day or the month comes first",
  ]);
  const said = await see(either, { dates: "dmy" });
  expect([said.ask, got(said)[0]]).toEqual([null, [10, "2026-04-03T00:00"]]);
  expect(
    (await mia.post(`${path}/imports`, { csv: file(either), spec: spec({ dates: "dmy" }), confirmed: true })).body,
  ).toMatchObject({ imported: 2 });
});

test("B59 a CSV import must name a consent column or a declared basis, and its consent fills only where nothing newer is known", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const csv = "email,opt in\nann@shop.example,yes\nbo@shop.example,no\n";
  const people = { type: "identify", columns: { email: "email" } };
  const refused = await mia.post(`${path}/imports/preview`, { csv, spec: people });
  expect(refused.status).toBe(400);
  expect(refused.body.error.issues).toEqual([
    { path: "spec.basis", message: "Name a consent column or declare the basis these people are contacted on" },
  ]);

  const done = await mia.post(`${path}/imports`, {
    csv,
    spec: { ...people, columns: { email: "email", "opt in": "consent.marketing" } },
    confirmed: true,
  });
  expect(done.body).toMatchObject({ imported: 2, skipped: 0 });
  await route();
  const consent = async (email: string) =>
    (await mia.get(`${path}/profiles?email=${email}`)).body.profile.consent.marketing;
  expect(await consent("ann@shop.example")).toMatchObject({
    granted: true,
    source: "csv-import",
    at: "1970-01-01T00:00:00.000Z",
  });
  expect(await consent("bo@shop.example")).toMatchObject({ granted: false });
  const [audit] = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ detail: any }>(
        sql`select detail from audit_log where workspace_id = ${ws} and action = 'import.run'`,
      ),
    )
  ).rows;
  expect(audit!.detail).toMatchObject({ rows: 2, skipped: 0 });
});

test("B264 a store sale from a file is tied to the visit and ad click before it, counts on the day it happened, and goes to ad tools as a store sale", async () => {
  const vendor = await fakeVendor();
  try {
    const { ws, path, users } = await h.workspace({ mia: { role: "owner" } });
    const mia = users.mia!;
    const ago = (days: number) => new Date(clock.getTime() - days * 86_400_000);
    await mia.put(`${path}/connections/meta`, { module: "meta", secrets: { accessToken: "EAAB".padEnd(30, "x") } });
    const config = {
      v: 1,
      consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "api" } },
      destinations: {
        meta: { module: "meta", connection: "meta", settings: { pixelId: "1234567890" }, purposes: ["marketing"] },
      },
    };
    expect((await mia.put(`${path}/draft`, { config })).status).toBe(200);
    expect((await mia.post(`${path}/publish`)).status).toBe(200);
    // Fay clicked a Google ad 20 days ago and left her email.
    const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
    const ingest = createIngest(h.t.db, { now: () => ago(20) });
    const headers = { origin: "https://shop.example" };
    const signals = { cmp: "api" };
    const answer = await ingest.request("/v1/consent", {
      method: "POST",
      headers,
      body: JSON.stringify({ writeKey: web.writeKey, purposes: ["analytics", "marketing"], signals }),
    });
    const cookie = answer.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const { anonymousId } = (await answer.json()) as { anonymousId: string };
    const context = {
      consent: { purposes: ["analytics", "marketing"], signals },
      clickIds: { gclid: "G-FAY", fbclid: "F-FAY" },
      campaign: { source: "google", medium: "cpc", name: "autumn" },
      page: { url: "https://shop.example/" },
    };
    const batch = [{ type: "page" }, { type: "identify", traits: { email: "fay@shop.example" } }].map((e) => ({
      ...e,
      messageId: randomUUID(),
      anonymousId,
      context,
    }));
    expect(
      (
        await ingest.request("/v1/batch", {
          method: "POST",
          headers: { ...headers, cookie },
          body: JSON.stringify({ writeKey: web.writeKey, batch }),
        })
      ).status,
    ).toBe(200);
    await route();

    // She bought in the shop 10 days ago. Gus is new, and his sale was 70 days ago. The third row
    // has only the click id someone kept, and the fourth a click nobody made.
    const csv = `Order,Email,Amount,Date,GCLID\nS-1,Fay@Shop.example,"$1,200.50",${ago(10).toISOString()},\nS-2,gus@shop.example,80,${ago(70).toISOString()},\nS-3,,30,${ago(9).toISOString()},G-FAY\nS-4,,30,${ago(9).toISOString()},G-NOBODY\n`;
    const spec = {
      type: "track",
      event: "Order Completed",
      offline: "store",
      currency: "USD",
      columns: { Order: "id", Email: "email", Amount: "amount", Date: "timestamp", GCLID: "click.gclid" },
      basis: { kind: "consent_elsewhere", purposes: ["marketing"] },
    };
    const preview = (await mia.post(`${path}/imports/preview`, { csv, spec })).body;
    expect(preview).toMatchObject({
      total: 4,
      blocked: 1,
      value: 1310.5,
      match: { known: 2, clicked: 2, clicks: { Google: 2, Meta: 2 } },
      tools: [{ destination: "meta", title: "Meta", going: 3, tooOld: 1 }],
    });
    expect(preview.rows[3].issues).toEqual([{ message: "nobody who visited your site made this ad click" }]);
    expect((await mia.post(`${path}/imports`, { csv, spec, confirmed: true, file: "till.csv" })).body).toMatchObject({
      imported: 3,
      skipped: 1,
    });
    await route();
    vendor.respond({ status: 200, body: { events_received: 2 } });
    const versions = new VersionCache(h.t.db);
    await versions.refresh();
    await deliverDue({ db: h.t.db, versions, catalogue, now: () => clock, secretKey: h.secretKey, fetch: via(vendor) });
    const sent = vendor.requests.flatMap((r) => r.body.data);
    expect(sent).toHaveLength(2);
    expect(sent.find((e) => e.custom_data.order_id === "S-1")).toMatchObject({
      event_name: "Purchase",
      action_source: "physical_store",
      event_time: Math.floor(ago(10).getTime() / 1000),
      user_data: { fbc: `fb.1.${ago(20).getTime()}.F-FAY` },
      custom_data: { value: 1200.5, currency: "USD" },
    });

    // On its own day, credited to the visit before it.
    const month = (await mia.get(`${path}/performance?days=30`)).body;
    expect(month.totals).toMatchObject({ orders: 2, sales: 1230.5 });
    expect(month.series.filter((d: { orders: number }) => d.orders).map((d: { sales: number }) => d.sales)).toEqual([
      1200.5, 30,
    ]);
    expect(month.campaigns).toEqual([
      expect.objectContaining({ campaign: "autumn", channel: "Paid search", orders: 2 }),
    ]);
    expect((await mia.get(`${path}/performance?days=7`)).body.totals.orders).toBe(0);

    // The click she made keeps its own time, whatever a file says later.
    const clicks = await asSystem(h.t.db, (tx) =>
      tx.execute<{ at: string }>(sql`select captured_at as at from profile_click_ids where workspace_id = ${ws}`),
    );
    expect(clicks.rows.map((r) => new Date(r.at).getTime())).toEqual([ago(20).getTime(), ago(20).getTime()]);

    const { body } = await mia.get(`${path}/offline`);
    expect(body).toMatchObject({
      sales: 3,
      known: 2,
      clicked: 2,
      currency: "USD",
      value: 1310.5,
      unrated: [],
      places: [{ place: "store", n: 3 }],
      tools: [{ destination: "meta", sent: 2, failed: 1 }],
    });
    expect(body.files).toEqual([expect.objectContaining({ file: "till.csv", imported: 3, skipped: 1 })]);

    // A till's own server says the same, and gets the same.
    const till = await seedSource(h.t.db, "server", [], ws, "till");
    const sale = {
      type: "track",
      event: "Order Completed",
      messageId: "till-1",
      userId: "u-fay",
      timestamp: ago(5).toISOString(),
      properties: { order_id: "S-9", value: 40, currency: "USD" },
      context: { offline: "store", traits: { email: "fay@shop.example" }, consent: { purposes: ["marketing"] } },
    };
    expect(
      (
        await createIngest(h.t.db, { now: () => clock }).request("/v1/batch", {
          method: "POST",
          headers: { authorization: `Basic ${btoa(`${till.writeKey}:${till.secret}`)}` },
          body: JSON.stringify({ batch: [sale] }),
        })
      ).status,
    ).toBe(200);
    await route();
    vendor.requests.length = 0;
    await deliverDue({ db: h.t.db, versions, catalogue, now: () => clock, secretKey: h.secretKey, fetch: via(vendor) });
    expect(vendor.requests[0]!.body.data[0]).toMatchObject({
      action_source: "physical_store",
      user_data: { fbc: `fb.1.${ago(20).getTime()}.F-FAY` },
    });
    expect(
      (await mia.get(`${path}/performance?days=30`)).body.series
        .filter((d: { orders: number }) => d.orders)
        .map((d: { sales: number }) => d.sales),
    ).toEqual([1200.5, 30, 40]);
  } finally {
    await vendor.close();
  }
});

test("B188 a file with semicolons or tabs is read as one with commas, and spaces round a name don't matter", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const spec = {
    type: "track",
    event: "Order Completed",
    offline: "store",
    currency: "EUR",
    basis: { kind: "contract", purposes: ["marketing"] },
    columns: { Email: "email", Betrag: "amount", "Name, voll": "trait.name" },
  };
  for (const csv of [
    'Email; Betrag ;"Name, voll"\r\nann@shop.example;1.200,50;Ann, die Erste\r\n',
    'Email\tBetrag\t"Name, voll"\nann@shop.example\t1.200,50\tAnn, die Erste\n',
    'Email, Betrag,"Name, voll"\nann@shop.example,"1.200,50","Ann, die Erste"\n',
  ]) {
    const { body } = await users.mia!.post(`${path}/imports/preview`, { csv, spec });
    expect(body).toMatchObject({ total: 1, blocked: 0, value: 1200.5, currency: "EUR" });
    expect(body.rows[0].event).toMatchObject({
      properties: { value: 1200.5 },
      context: { traits: { email: "ann@shop.example", name: "Ann, die Erste" } },
    });
  }
});

test("B45 B264 a file's local phone numbers are matched in its source's country before it goes in, as after", async () => {
  const { path, users } = await h.workspace({ mia: { role: "owner" } });
  const mia = users.mia!;
  const file = (order: string, phone: string) => ({
    csv: `Order,Phone,Amount\n${order},${phone},30\n`,
    spec: {
      type: "track",
      event: "Order Completed",
      offline: "store",
      currency: "MYR",
      columns: { Order: "id", Phone: "phone", Amount: "amount" },
      source: "counter",
      basis: { kind: "consent_elsewhere", purposes: ["marketing"] },
    },
  });
  const first = await mia.post(`${path}/imports`, { ...file("P-1", "+60123456789"), confirmed: true });
  expect([first.status, first.body.imported]).toEqual([200, 1]);
  await route();
  const local = file("P-2", "012-345 6789");
  expect((await mia.post(`${path}/imports/preview`, local)).body.match.known).toBe(0);
  const { sources } = (await mia.get(`${path}/sources`)).body;
  const { id } = sources.find((s: { name: string }) => s.name === "counter");
  expect((await mia.patch(`${path}/sources/${id}`, { country: "MY" })).status).toBe(200);
  expect((await mia.post(`${path}/imports/preview`, local)).body.match.known).toBe(1);
});

test("B188 an import cut off partway says how far it got, and the file again brings in the rest without counting any twice", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "owner" } });
  const mia = users.mia!;
  const file = {
    csv: `Order,Email,Amount\n${Array.from({ length: 700 }, (_, i) => `R-${i},r${i}@shop.example,10`).join("\n")}\nR-x,not-an-email,10\n`,
    file: "till.csv",
    spec: {
      type: "track",
      event: "Order Completed",
      offline: "store",
      currency: "USD",
      columns: { Order: "id", Email: "email", Amount: "amount" },
      basis: { kind: "consent_elsewhere", purposes: ["marketing"] },
    },
    confirmed: true,
  };
  const files = async () => (await mia.get(`${path}/offline`)).body.files;
  const asOwner = (change: string) =>
    h.t.db.transaction(async (tx) => {
      await tx.execute(sql`set local role none`);
      await tx.execute(sql.raw(change));
    });
  // The database refuses one past the first 500 rows.
  await asOwner(
    "alter table ingest_queue add constraint gone check (body->'properties'->>'order_id' is distinct from 'R-600')",
  );
  expect((await mia.post(`${path}/imports`, file)).status).toBe(500);
  // It could still be going, for a while.
  expect(await files()).toMatchObject([{ file: "till.csv", rows: 701, imported: 500, skipped: 1, stopped: false }]);
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`update imports set created_at = created_at - interval '1 hour' where workspace_id = ${ws}`),
  );
  expect(await files()).toMatchObject([{ imported: 500, stopped: true }]);
  await asOwner("alter table ingest_queue drop constraint gone");

  expect((await mia.post(`${path}/imports`, file)).body).toMatchObject({ imported: 700, skipped: 1 });
  expect(await files()).toMatchObject([
    { imported: 700, stopped: false },
    { imported: 500, stopped: false },
  ]);
  expect(await queued(ws)).toBe(700);
});
