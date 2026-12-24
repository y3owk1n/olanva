import { generateKeyPairSync } from "node:crypto";
import { asSystem } from "@olanva/db";
import { deriveEventId } from "@olanva/ids";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { checkAlerts, pullSources, startPulls } from "@olanva/worker";
import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import {
  clock,
  crmShop,
  daysAgo,
  fakeHubspot,
  fakeSalesforce,
  h,
  hubspotSource,
  route,
  setClock,
  sha,
  useApp,
  vendor,
} from "./connected.js";

useApp();

test("B183 a HubSpot pull fetches only what changed since its cursor, and a restart resumes from it without gaps or repeats", async () => {
  setClock(new Date());
  const s = await hubspotSource({ deals: false });
  const hs = fakeHubspot();
  const t0 = clock.getTime();
  const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString();
  // 150 contacts, two pages. One changed before the source was connected.
  hs.contacts.push({
    id: "old",
    properties: { email: "old@shop.example", createdate: at(-600), lastmodifieddate: at(-60) },
  });
  for (let i = 0; i < 150; i++)
    hs.contacts.push({
      id: `c${i}`,
      properties: { email: `p${i}@shop.example`, createdate: at(1), lastmodifieddate: at(1 + i) },
    });
  const pull = () => pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: hs.fetch });

  // The second page fails: the first is kept with its cursor, and the error shows.
  hs.fails.add(3);
  setClock(new Date(clock.getTime() + 3 * 60_000));
  await pull();
  expect((await s.ids()).length).toBe(100);
  expect((await s.mia.get(`${s.path}/sources/${s.id}/health`)).body.lastError.message).toContain(
    "HubSpot answered 500",
  );

  setClock(new Date(clock.getTime() + 6 * 60_000));
  await pull();
  // First from when the source was connected, then from the first page's newest change less
  // five minutes for the search's lag.
  expect(hs.starts).toEqual([expect.any(Number), Date.parse(at(100)) - 5 * 60_000]);
  expect(hs.starts[0]).toBeGreaterThanOrEqual(t0);
  expect(hs.starts[0]).toBeLessThan(Date.parse(at(1)));
  const after = await s.ids();
  expect(after.length).toBe(150);
  expect(after.every((r) => r.n === 1)).toBe(true);
  // Those inside the margin were read twice, and count once.
  const health = (await s.mia.get(`${s.path}/sources/${s.id}/health`)).body;
  expect(health.lastError).toBeNull();
  // Summed, as the clock may cross midnight.
  expect(health.days.reduce((n: number, d: any) => n + d.received, 0)).toBe(150);
  expect(health.days.every((d: any) => d.rejected === 0)).toBe(true);

  // Nothing new: the overlap is read again, as the same events. Then one contact changes.
  setClock(new Date(clock.getTime() + 6 * 60_000));
  await pull();
  expect((await s.ids()).length).toBe(150);
  hs.contacts[5]!.properties = { ...hs.contacts[5]!.properties, phone: "+14155550100", lastmodifieddate: at(200) };
  setClock(new Date(clock.getTime() + 6 * 60_000));
  await pull();
  expect((await s.ids()).length).toBe(151);
  // The search's own lag aside, nothing ever asked for what changed before the cursor.
  await route();
  expect((await s.mia.get(`${s.path}/profiles?hubspot_id=old`)).status).toBe(404);
  expect(
    (await s.mia.get(`${s.path}/profiles?email=p4@shop.example`)).body.profile.identifiers
      .map((i: any) => i.type)
      .sort(),
  ).toEqual(["email", "hubspot_id", "phone"]);
});

test("B184 a CRM record becomes an identify with its email, phone and CRM id, and a stage reached after connecting becomes the mapped event", async () => {
  setClock(new Date());
  const s = await hubspotSource();
  const hs = fakeHubspot();
  const t0 = clock.getTime();
  const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString();
  hs.contacts.push({
    id: "101",
    properties: {
      email: "Fay@Shop.example",
      phone: "+1 415 555 0101",
      firstname: "Fay",
      createdate: at(-900),
      lastmodifieddate: at(2),
      hs_v2_date_entered_marketingqualifiedlead: at(2),
    },
  });
  // A lead qualified long ago, changed today for another reason, fires nothing.
  hs.contacts.push({
    id: "102",
    properties: {
      email: "gus@shop.example",
      createdate: at(-900),
      lastmodifieddate: at(2),
      hs_v2_date_entered_marketingqualifiedlead: at(-800),
    },
  });
  hs.deals.push({
    id: "9001",
    properties: {
      amount: "1200.50",
      deal_currency_code: "EUR",
      pipeline: "default",
      dealstage: "closedwon",
      hs_lastmodifieddate: at(3),
      hs_v2_date_entered_closedwon: at(3),
    },
  });
  hs.links.set("9001", "101");
  setClock(new Date(clock.getTime() + 4 * 60_000));
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: hs.fetch });
  await route();

  const fay = (await s.mia.get(`${s.path}/profiles?hubspot_id=101`)).body.profile;
  expect(fay.identifiers.map((i: any) => `${i.type}:${i.value}`).sort()).toEqual([
    "email:fay@shop.example",
    "hubspot_id:101",
    "phone:+14155550101",
  ]);
  expect(fay.traits.firstName.value).toBe("Fay");
  const named = async (name: string) =>
    (await s.mia.get(`${s.path}/events?name=${encodeURIComponent(name)}`)).body.events as any[];
  expect(await named("Lead Qualified")).toHaveLength(1);
  const [won] = await named("Deal Won");
  const deal = (await s.mia.get(`${s.path}/events/${won.eventId}`)).body.copies[0].body;
  expect(deal).toMatchObject({ timestamp: at(3), properties: { deal_id: "9001", value: 1200.5, currency: "EUR" } });
  const [row] = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ profile_id: string }>(sql`select profile_id from events where event_id = ${won.eventId}`),
    )
  ).rows;
  expect(row!.profile_id).toBe(fay.id);
});

test("B59 a CRM consent property counts when it changes, and one seen for the first time is dated at the record's creation", async () => {
  setClock(new Date());
  const s = await hubspotSource({ deals: false, consent: { marketing: "ads_opt_in" } });
  const hs = fakeHubspot();
  const t0 = clock.getTime();
  const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString();
  const pull = async (minutes: number) => {
    setClock(new Date(t0 + minutes * 60_000));
    await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: hs.fetch });
    await route();
  };
  const ivy = () =>
    s.mia.get(`${s.path}/profiles?email=ivy@shop.example`).then((r) => r.body.profile.consent.marketing);
  hs.contacts.push({
    id: "201",
    properties: { email: "ivy@shop.example", createdate: at(-900), lastmodifieddate: at(1), ads_opt_in: "true" },
  });
  await pull(2);
  expect(await ivy()).toMatchObject({ granted: true, source: "crm", at: at(-900) });

  // Changed in the CRM: dated when the record changed. A later edit of another field changes nothing.
  hs.contacts[0]!.properties = { ...hs.contacts[0]!.properties, ads_opt_in: "false", lastmodifieddate: at(10) };
  await pull(11);
  expect(await ivy()).toMatchObject({ granted: false, at: at(10) });
  hs.contacts[0]!.properties = { ...hs.contacts[0]!.properties, firstname: "Ivy", lastmodifieddate: at(20) };
  await pull(21);
  expect(await ivy()).toMatchObject({ granted: false, at: at(10) });
});

test("B202 a CRM record carrying the visitor id from a form's hidden field links to that visitor's web profile", async () => {
  setClock(new Date());
  const s = await hubspotSource({ deals: false, visitorProperty: "ol_visitor" });
  const hs = fakeHubspot();
  const t0 = clock.getTime();
  const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString();
  // The visitor browsed first, known only by the id the form carried.
  const web = await seedSource(h.t.db, "server", [], s.ws, "site");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const viewed = {
    type: "track",
    event: "Pricing Viewed",
    anonymousId: "anon-7",
    messageId: "m-pricing",
    timestamp: at(0),
  };
  expect(
    (
      await ingest.request("/v1/batch", {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${web.writeKey}:${web.secret}`)}` },
        body: JSON.stringify({ batch: [viewed] }),
      })
    ).status,
  ).toBe(200);
  await route();

  hs.contacts.push({
    id: "301",
    properties: { email: "kit@shop.example", createdate: at(1), lastmodifieddate: at(1), ol_visitor: "anon-7" },
  });
  setClock(new Date(t0 + 3 * 60_000));
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: hs.fetch });
  await route();

  const kit = (await s.mia.get(`${s.path}/profiles?email=kit@shop.example`)).body.profile;
  expect(kit.identifiers.map((i: any) => i.type).sort()).toEqual(["anonymous_id", "email", "hubspot_id"]);
  const [row] = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ profile_id: string }>(sql`select profile_id from events where event_id = ${"m-pricing"}`),
    )
  ).rows;
  expect(row!.profile_id).toBe(kit.id);
});

test("B185 a CRM conversion to Google Ads carries the click id the person was last seen with inside the click window before it, else their hashed email", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = JSON.stringify({
    client_email: "ol@p.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  const s = await crmShop({
    name: "ads",
    module: "google-ads",
    settings: {
      conversionId: "AW-123456789",
      conversionLabel: "AbC-dEf",
      customerId: "123-456-7890",
      conversionActionId: "987654321",
      offlineActionId: "555000111",
    },
    events: { "Deal Won": {} },
    secrets: { serviceAccountKey: key },
  });
  // Fay clicked 95 days ago and won 10 days ago, inside 90 days of her click. Gus clicked after his.
  const click = (who: string, gclid: string, at: Date) => ({
    type: "identify",
    messageId: `id-${who}`,
    anonymousId: `anon-${who}`,
    timestamp: at.toISOString(),
    traits: { email: `${who}@shop.example` },
    context: { clickIds: { gclid }, clickSeen: { gclid: at.getTime() } },
  });
  setClock(new Date());
  const now = clock;
  expect((await s.visited([click("fay", "G-FAY", daysAgo(95)), click("gus", "G-GUS", daysAgo(5))])).status).toBe(200);
  await route();
  s.hs.contacts.push({
    id: "401",
    properties: {
      email: "fay@shop.example",
      createdate: daysAgo(100).toISOString(),
      lastmodifieddate: daysAgo(10).toISOString(),
    },
  });
  s.hs.contacts.push({
    id: "402",
    properties: {
      email: "gus@shop.example",
      createdate: daysAgo(100).toISOString(),
      lastmodifieddate: daysAgo(10).toISOString(),
    },
  });
  for (const [deal, contact] of [
    ["9401", "401"],
    ["9402", "402"],
  ] as const) {
    s.hs.deals.push({
      id: deal,
      properties: {
        amount: "500",
        deal_currency_code: "USD",
        hs_lastmodifieddate: daysAgo(10).toISOString(),
        hs_v2_date_entered_closedwon: daysAgo(10).toISOString(),
      },
    });
    s.hs.links.set(deal, contact);
  }
  vendor.requests.length = 0;
  vendor.respond(
    { status: 200, body: { access_token: "tok-1", expires_in: 3600 } },
    { status: 200, body: { requestId: "r1" } },
  );
  setClock(now);
  await s.pull();

  const ingest = vendor.requests.find((r) => r.path === "/v1/events:ingest")!;
  // Under the action Google takes such sales by, not the one for the site.
  expect(ingest.body.destinations[0].productDestinationId).toBe("555000111");
  const sent = Object.fromEntries(ingest.body.events.map((e: any) => [e.transactionId, e]));
  expect(sent["9401"]).toMatchObject({
    adIdentifiers: { gclid: "G-FAY" },
    userData: { userIdentifiers: [{ emailAddress: sha("fay@shop.example") }] },
  });
  expect(sent["9402"].adIdentifiers).toBeUndefined();
  expect(sent["9402"].userData).toEqual({ userIdentifiers: [{ emailAddress: sha("gus@shop.example") }] });
  expect(ingest.raw).not.toContain("G-GUS");
});

test("B186 a CRM conversion to Meta is system generated with the lead id, and one that happened beyond Meta's 7 days is reported, not sent", async () => {
  const s = await crmShop(
    {
      name: "meta",
      module: "meta",
      settings: { pixelId: "1234567890" },
      secrets: { accessToken: "EAAB".padEnd(30, "x") },
    },
    { leadIdProperty: "meta_lead" },
  );
  s.hs.contacts.push({
    id: "501",
    properties: {
      email: "liv@shop.example",
      meta_lead: "1234567890123456789",
      createdate: daysAgo(30).toISOString(),
      lastmodifieddate: daysAgo(20).toISOString(),
    },
  });
  for (const [deal, at] of [
    ["9501", 2],
    ["9502", 9],
  ] as const) {
    s.hs.deals.push({
      id: deal,
      properties: {
        amount: "80",
        deal_currency_code: "EUR",
        hs_lastmodifieddate: daysAgo(at).toISOString(),
        hs_v2_date_entered_closedwon: daysAgo(at).toISOString(),
      },
    });
    s.hs.links.set(deal, "501");
  }
  vendor.requests.length = 0;
  vendor.respond({ status: 200, body: { events_received: 1 } });
  await s.pull();

  expect(vendor.requests).toHaveLength(1);
  const [sent] = vendor.requests[0]!.body.data;
  expect(sent).toMatchObject({
    event_name: "Deal Won",
    action_source: "system_generated",
    event_time: Math.floor(daysAgo(2).getTime() / 1000),
    user_data: { em: sha("liv@shop.example") },
    custom_data: { event_source: "crm", lead_event_source: "HubSpot", value: 80, currency: "EUR" },
  });
  // Sent as a number, every digit kept.
  expect(vendor.requests[0]!.raw).toContain('"lead_id":1234567890123456789');
  const old = await asSystem(h.t.db, (tx) =>
    tx.execute<{ status: string; last_error: { message: string } }>(
      sql`select d.status, d.last_error from deliveries d join events e on e.id = d.event_row where d.workspace_id = ${s.ws} and e.body->'properties'->>'deal_id' = '9502'`,
    ),
  );
  expect(old.rows).toEqual([{ status: "dead", last_error: { message: "happened longer ago than Meta accepts" } }]);
});

test("B187 a contact read from a HubSpot account is never written back to it, and a write that changes nothing is skipped as unchanged", async () => {
  const s = await crmShop({
    name: "crm",
    module: "hubspot",
    settings: { properties: { firstName: "firstname", plan: "plan_name" } },
    secrets: { accessToken: "pat-1" },
  });
  s.hs.contacts.push({
    id: "601",
    properties: {
      email: "max@shop.example",
      firstname: "Max",
      createdate: daysAgo(3).toISOString(),
      lastmodifieddate: daysAgo(1).toISOString(),
    },
  });
  await s.pull();
  expect(s.hs.upserts).toEqual([]);
  const status = async () =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ event_id: string; status: string; skip_reason: string | null }>(
          sql`select event_id, status, skip_reason from deliveries where workspace_id = ${s.ws} and destination = 'crm' order by id`,
        ),
      )
    ).rows;
  expect((await status()).map((r) => [r.status, r.skip_reason])).toEqual([["skipped", "own account"]]);

  // The site names a plan: written once, then not again until it changes, and then only what changed.
  const plan = (id: string, value: string) => ({
    type: "identify",
    messageId: id,
    userId: "u-max",
    traits: { email: "max@shop.example", firstName: "Max", plan: value },
  });
  for (const [id, value] of [
    ["p1", "gold"],
    ["p2", "gold"],
    ["p3", "platinum"],
  ] as const) {
    expect((await s.visited([plan(id, value)])).status).toBe(200);
    await route(s.fetch);
  }
  expect(s.hs.upserts.map((u) => [u.portal, u.inputs])).toEqual([
    [
      111,
      [
        {
          idProperty: "email",
          id: "max@shop.example",
          properties: { firstname: "Max", plan_name: "gold", email: "max@shop.example" },
        },
      ],
    ],
    [
      111,
      [
        {
          idProperty: "email",
          id: "max@shop.example",
          properties: { plan_name: "platinum", email: "max@shop.example" },
        },
      ],
    ],
  ]);
  expect((await status()).slice(1).map((r) => [r.event_id, r.status, r.skip_reason])).toEqual([
    ["p1", "sent", null],
    ["p2", "skipped", "unchanged"],
    ["p3", "sent", null],
  ]);
});

test("B187 a write tried again never puts an old value back over a newer one", async () => {
  const s = await crmShop({
    name: "crm",
    module: "hubspot",
    settings: { properties: { plan: "plan_name", city: "city" } },
    secrets: { accessToken: "pat-1" },
  });
  let down = false;
  const fetch: typeof globalThis.fetch = (input, init) =>
    down && String(input).includes("upsert")
      ? Promise.resolve(new Response("{}", { status: 500 }))
      : s.fetch(input, init);
  const say = async (id: string, traits: object) =>
    expect(
      (
        await s.visited([
          { type: "identify", messageId: id, userId: "u-max", traits: { email: "max@shop.example", ...traits } },
        ])
      ).status,
    ).toBe(200);
  const later = (seconds: number) => setClock(new Date(clock.getTime() + seconds * 1000));
  // What HubSpot has after it all, and what it was asked.
  const asked = () => s.hs.upserts.splice(0).flatMap((u) => u.inputs.map((i) => i.properties));

  // The first one fails, and a newer one that says less gets there before it is tried again.
  down = true;
  await say("w1", { plan: "gold", city: "Ipoh" });
  await route(fetch);
  down = false;
  later(5);
  await say("w2", { plan: "platinum" });
  await route(fetch);
  later(120);
  await route(fetch);
  expect(asked()).toEqual([
    { email: "max@shop.example", plan_name: "platinum" },
    { email: "max@shop.example", city: "Ipoh" },
  ]);

  // One that fails, and then they are back on what HubSpot has already.
  down = true;
  later(5);
  await say("w3", { plan: "silver" });
  await route(fetch);
  down = false;
  later(5);
  await say("w4", { plan: "platinum" });
  await route(fetch);
  later(120);
  await route(fetch);
  expect(asked()).toEqual([]);

  // Two at once. The second waits for how the first goes, so it isn't left out as the same.
  down = true;
  later(5);
  await say("w5", { plan: "bronze" });
  await say("w6", { plan: "bronze" });
  await route(fetch);
  down = false;
  later(120);
  await route(fetch);
  expect(asked()).toEqual([{ email: "max@shop.example", plan_name: "bronze" }]);

  // Many at once for one person each get there, in turn, and none counts as tried more than once.
  later(5);
  const plans = Array.from({ length: 30 }, (_, i) => `plan ${i}`);
  for (const [i, plan] of plans.entries()) await say(`m${i}`, { plan });
  await route(fetch);
  expect(asked().map((p) => p["plan_name"])).toEqual(plans);
  const tries = await asSystem(h.t.db, (tx) =>
    tx.execute<{ went: string }>(
      sql`select d.status || ' ' || d.attempts as went from deliveries d join events e on e.id = d.event_row
        where e.event_id like 'm%' and d.workspace_id = ${s.ws}`,
    ),
  );
  expect(tries.rows.map((d) => d.went)).toEqual(plans.map(() => "sent 1"));
});

test("B187 a contact read from one HubSpot account is written to another", async () => {
  const s = await crmShop({ name: "crm", module: "hubspot", settings: {}, secrets: { accessToken: "pat-2" } });
  s.hs.contacts.push({
    id: "701",
    properties: {
      email: "noa@shop.example",
      firstname: "Noa",
      createdate: daysAgo(3).toISOString(),
      lastmodifieddate: daysAgo(1).toISOString(),
    },
  });
  await s.pull();
  expect(s.hs.upserts).toEqual([
    {
      portal: 222,
      inputs: [
        { idProperty: "email", id: "noa@shop.example", properties: { firstname: "Noa", email: "noa@shop.example" } },
      ],
    },
  ]);
});

test("B184 Salesforce leads and contacts become identifies with their ids, and an opportunity stage reached after connecting becomes the mapped event on its primary contact", async () => {
  setClock(new Date());
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  expect(
    (
      await mia.put(`${w.path}/connections/sf`, {
        module: "salesforce",
        secrets: { clientId: "ck-1", clientSecret: "cs-1" },
      })
    ).status,
  ).toBe(200);
  const made = await mia.post(`${w.path}/sources`, {
    name: "sf",
    type: "connector",
    module: "salesforce",
    connection: "sf",
    settings: { domain: "acme.my.salesforce.com", currency: "USD" },
  });
  expect(made.status).toBe(201);
  const sf = fakeSalesforce();
  const t0 = clock.getTime();
  const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString().replace("Z", "+0000");
  sf.objects["Lead"]!.push({
    Id: "00Q1",
    Email: "Ola@Shop.example",
    Phone: "+1 415 555 0199",
    FirstName: "Ola",
    Status: "Qualified",
    IsConverted: true,
    ConvertedDate: new Date(t0).toISOString().slice(0, 10),
    ConvertedContactId: "0031",
    CreatedDate: at(-900),
    SystemModstamp: at(20),
  });
  sf.objects["Contact"]!.push({ Id: "0031", Email: "ola@shop.example", CreatedDate: at(20), SystemModstamp: at(20) });
  sf.objects["Opportunity"]!.push(
    {
      Id: "0061",
      StageName: "Closed Won",
      Amount: 2500,
      LastStageChangeDate: at(30),
      OpportunityContactRoles: { records: [{ ContactId: "0031" }] },
      CreatedDate: at(-60),
      SystemModstamp: at(30),
    },
    {
      Id: "0062",
      StageName: "Closed Won",
      Amount: 10,
      LastStageChangeDate: at(31),
      OpportunityContactRoles: null,
      CreatedDate: at(-60),
      SystemModstamp: at(31),
    },
    {
      Id: "0063",
      StageName: "Closed Won",
      Amount: 99,
      LastStageChangeDate: at(-500),
      OpportunityContactRoles: { records: [{ ContactId: "0031" }] },
      CreatedDate: at(-600),
      SystemModstamp: at(40),
    },
  );
  // The second opportunity batch fails, so the first is kept and the read resumes after it.
  sf.fails.add(4);
  setClock(new Date(t0 + 4 * 60_000));
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: sf.fetch });
  setClock(new Date(t0 + 10 * 60_000));
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: sf.fetch });
  await route();

  const ola = (await mia.get(`${w.path}/profiles?salesforce_id=0031`)).body.profile;
  expect(ola.identifiers.map((i: any) => `${i.type}:${i.value}`).sort()).toEqual([
    "email:ola@shop.example",
    "phone:+14155550199",
    "salesforce_id:0031",
    "salesforce_lead_id:00Q1",
  ]);
  const named = async (name: string) =>
    (await mia.get(`${w.path}/events?name=${encodeURIComponent(name)}`)).body.events as any[];
  expect(await named("Lead Converted")).toHaveLength(1);
  // One with nobody on it is money won too, about no one.
  const won = (await named("Deal Won")).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  expect(won).toHaveLength(2);
  const [body, alone] = (
    await Promise.all(won.map(async (e) => (await mia.get(`${w.path}/events/${e.eventId}`)).body.copies[0].body))
  ).sort((a, b) => a.properties.deal_id.localeCompare(b.properties.deal_id));
  expect(alone).toMatchObject({
    properties: { deal_id: "0062", order_id: "0062", value: 10 },
    context: { externalIds: [] },
  });
  expect(body).toMatchObject({
    timestamp: new Date(t0 + 30 * 60_000).toISOString(),
    properties: { deal_id: "0061", value: 2500, currency: "USD" },
    context: { connector: { name: "salesforce", crm: true, account: "00Dacme" } },
  });
  const health = (await mia.get(`${w.path}/sources/${made.body.source.id}/health`)).body;
  expect(health).toMatchObject({ lastError: null, rejections: [] });
  // The retry asked only for opportunities from the kept batch's newest change, less five minutes.
  expect(sf.starts.filter((s) => s.startsWith("Opportunity"))[1]).toBe(
    `Opportunity ${new Date(t0 + 31 * 60_000 - 5 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z")}`,
  );
});

test("B186 and B187 an event from a site cannot claim to come from a connected app", async () => {
  const s = await crmShop({ name: "crm", module: "hubspot", settings: {}, secrets: { accessToken: "pat-1" } });
  // Segment's own context.app, and the collector's key, both sent by a site.
  const claim = {
    app: { name: "hubspot", version: "1.0" },
    connector: { name: "hubspot", title: "HubSpot", crm: true, account: "111" },
  };
  expect(
    (
      await s.visited([
        {
          type: "identify",
          messageId: "forged",
          userId: "u-zed",
          traits: { email: "zed@shop.example", firstName: "Zed" },
          context: claim,
        },
      ])
    ).status,
  ).toBe(200);
  await route(s.fetch);
  const [stored] = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ context: any }>(sql`select body->'context' as context from events where event_id = 'forged'`),
    )
  ).rows;
  expect(stored!.context).toEqual({ app: { name: "hubspot", version: "1.0" } });
  expect(s.hs.upserts).toEqual([
    {
      portal: 111,
      inputs: [
        { idProperty: "email", id: "zed@shop.example", properties: { firstname: "Zed", email: "zed@shop.example" } },
      ],
    },
  ]);
});

test("B202 the browser bundle names each CRM's hidden visitor field, by its form name where that differs", async () => {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  await mia.put(`${w.path}/connections/hs`, { module: "hubspot", secrets: { accessToken: "pat-1" } });
  await mia.put(`${w.path}/connections/sf`, {
    module: "salesforce",
    secrets: { clientId: "ck-1", clientSecret: "cs-1" },
  });
  expect(
    (
      await mia.post(`${w.path}/sources`, {
        name: "hs",
        type: "connector",
        module: "hubspot",
        connection: "hs",
        settings: { visitorProperty: "ol_visitor" },
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await mia.post(`${w.path}/sources`, {
        name: "sf",
        type: "connector",
        module: "salesforce",
        connection: "sf",
        settings: { domain: "acme.my.salesforce.com", visitorField: "Visitor_Id__c", formField: "00N5e00000AbCdE" },
      })
    ).status,
  ).toBe(201);
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const sdk = await (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  const config = JSON.parse(JSON.parse(sdk.match(/"(\{\\"workspaceId.*?\})"/)![0]));
  expect(config.formFields.sort()).toEqual(["00N5e00000AbCdE", "ol_visitor"]);
});

test("B183 a stage reached once is delivered and counted once, however often the record changes after", async () => {
  const s = await crmShop({
    name: "hook",
    module: "webhook",
    settings: { url: `${vendor.url}/in` },
    secrets: { authorization: "Bearer hook" },
  });
  s.hs.contacts.push({
    id: "801",
    properties: {
      email: "pia@shop.example",
      createdate: daysAgo(5).toISOString(),
      lastmodifieddate: daysAgo(1).toISOString(),
    },
  });
  s.hs.deals.push({
    id: "9801",
    properties: {
      amount: "300",
      deal_currency_code: "USD",
      hs_lastmodifieddate: daysAgo(1).toISOString(),
      hs_v2_date_entered_closedwon: daysAgo(1).toISOString(),
    },
  });
  s.hs.links.set("9801", "801");
  vendor.requests.length = 0;
  await s.pull();
  // Changed again two days later, after the collector has forgotten the ids it saw (B7).
  setClock(new Date(clock.getTime() + 48 * 3_600_000));
  await asSystem(h.t.db, (tx) => tx.execute(sql`delete from ingest_dedup where source_id = ${s.id}`));
  s.hs.deals[0]!.properties = {
    ...s.hs.deals[0]!.properties,
    amount: "320",
    hs_lastmodifieddate: daysAgo(0).toISOString(),
  };
  await s.pull();

  const won = deriveEventId(s.ws, "Deal Won", `${s.id}:deal:9801:closedwon`);
  // The second read came in, and is the same event from the same source, so it is kept once.
  expect((await s.mia.get(`${s.path}/sources/${s.id}/health`)).body.days.map((d: any) => d.received)).toEqual([2, 2]);
  const [copies] = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from events where workspace_id = ${s.ws} and event_id = ${won}`,
      ),
    )
  ).rows;
  expect(copies!.n).toBe(1);
  const rows = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ status: string }>(
        sql`select status from deliveries where workspace_id = ${s.ws} and event_id = ${won} and status <> 'skipped'`,
      ),
    )
  ).rows;
  expect(rows).toEqual([{ status: "sent" }]);
  expect(
    vendor.requests
      .filter((r) => r.path.endsWith("/in"))
      .flatMap((r) => r.body.batch)
      .filter((e: any) => e.event === "Deal Won"),
  ).toHaveLength(1);
  const [counted] = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ n: number }>(
        sql`select sum(count)::int as n from rollups where workspace_id = ${s.ws} and event = 'Deal Won'`,
      ),
    )
  ).rows;
  expect(counted!.n).toBe(1);
});

test("B189 a CRM read on a schedule alerts when its reads fail for the window, not when nothing changed", async () => {
  setClock(new Date());
  const s = await hubspotSource();
  const hs = fakeHubspot();
  const pull = () => pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: hs.fetch });
  const alerting = { db: h.t.db, now: () => clock, secretKey: h.secretKey };
  const messages = async () => (await s.mia.get(`${s.path}/alerts`)).body.alerts.map((a: any) => a.message);
  expect(
    (await s.mia.post(`${s.path}/alert-rules`, { name: "CRM quiet", kind: "silence", source: "crm", window: "1h" }))
      .status,
  ).toBe(201);
  // Nothing changed in HubSpot all afternoon, and every read worked.
  for (let i = 0; i < 4; i++) {
    setClock(new Date(clock.getTime() + 30 * 60_000));
    await pull();
    await checkAlerts(alerting);
  }
  expect(await messages()).toEqual([]);
  // Then the token stops working.
  for (let n = 1; n < 100; n++) hs.fails.add(hs.calls() + n);
  for (let i = 0; i < 3; i++) {
    setClock(new Date(clock.getTime() + 30 * 60_000));
    await pull();
    await checkAlerts(alerting);
  }
  expect(await messages()).toEqual(["crm hasn't been read in the last hour"]);
});

test("B211 a CRM conversion to TikTok goes as a custom CRM event with the lead id, apart from web events", async () => {
  const s = await crmShop(
    {
      name: "tt",
      module: "tiktok",
      settings: { pixelCode: "C9ABCDEF1234567890", crmEventSetId: "CRM7654321" },
      secrets: { accessToken: "tt".padEnd(30, "x") },
    },
    { tiktokLeadIdProperty: "tiktok_lead" },
  );
  s.hs.contacts.push({
    id: "901",
    properties: {
      email: "rae@shop.example",
      tiktok_lead: "7312345678901234567",
      createdate: daysAgo(4).toISOString(),
      lastmodifieddate: daysAgo(2).toISOString(),
    },
  });
  // Won 30 days ago, past the 7 days TikTok's web events are kept to.
  s.hs.deals.push({
    id: "9901",
    properties: {
      amount: "75",
      deal_currency_code: "USD",
      hs_lastmodifieddate: daysAgo(1).toISOString(),
      hs_v2_date_entered_closedwon: daysAgo(30).toISOString(),
    },
  });
  s.hs.links.set("9901", "901");
  // The site's own purchase, routed in the same pass.
  expect(
    (
      await s.visited([
        {
          type: "track",
          event: "Order Completed",
          messageId: "web-1",
          userId: "u-rae",
          properties: { order_id: "w1", revenue: 20, currency: "USD" },
          context: { page: { url: "https://shop.example/thanks" }, ip: "203.0.113.9" },
        },
      ])
    ).status,
  ).toBe(200);
  vendor.requests.length = 0;
  vendor.respond({ status: 200, body: { code: 0, message: "OK" } }, { status: 200, body: { code: 0, message: "OK" } });
  await s.pull();

  const sent = vendor.requests.filter((r) => r.path.endsWith("/event/track/"));
  const bySource = Object.fromEntries(sent.map((r) => [r.body.event_source, r.body]));
  expect(Object.keys(bySource).sort()).toEqual(["crm", "web"]);
  expect(bySource["web"]).toMatchObject({ event_source_id: "C9ABCDEF1234567890", data: [{ event: "Purchase" }] });
  expect(bySource["crm"].event_source_id).toBe("CRM7654321");
  expect(bySource["crm"].data).toEqual([
    expect.objectContaining({
      event: "Deal Won",
      lead: { lead_id: "7312345678901234567", lead_event_source: "HubSpot" },
      user: expect.objectContaining({ email: sha("rae@shop.example") }),
    }),
  ]);
});

test("B211 a CRM conversion to TikTok with no CRM event set id is skipped", async () => {
  const s = await crmShop({
    name: "tt",
    module: "tiktok",
    settings: { pixelCode: "C9ABCDEF1234567890" },
    secrets: { accessToken: "tt".padEnd(30, "x") },
  });
  s.hs.contacts.push({
    id: "902",
    properties: {
      email: "sol@shop.example",
      createdate: daysAgo(4).toISOString(),
      lastmodifieddate: daysAgo(2).toISOString(),
    },
  });
  s.hs.deals.push({
    id: "9902",
    properties: {
      hs_lastmodifieddate: daysAgo(1).toISOString(),
      hs_v2_date_entered_closedwon: daysAgo(1).toISOString(),
    },
  });
  s.hs.links.set("9902", "902");
  vendor.requests.length = 0;
  await s.pull();
  expect(vendor.requests.filter((r) => r.path.endsWith("/event/track/"))).toEqual([]);
  const rows = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ status: string; skip_reason: string }>(
        sql`select d.status, d.skip_reason from deliveries d join events e on e.id = d.event_row where d.workspace_id = ${s.ws} and e.name = 'Deal Won'`,
      ),
    )
  ).rows;
  expect(rows).toEqual([{ status: "skipped", skip_reason: "filter" }]);
});

test("B221 a Pipedrive pull makes an identify per changed person and one Deal Won per deal won after connecting, on its person, fetched if unchanged", async () => {
  setClock(new Date());
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  expect(
    (await mia.put(`${w.path}/connections/pipedrive`, { module: "pipedrive", secrets: { apiToken: "pd-token" } }))
      .status,
  ).toBe(200);
  expect(
    (
      await mia.post(`${w.path}/sources`, {
        name: "crm",
        type: "connector",
        module: "pipedrive",
        connection: "pipedrive",
        settings: { companyDomain: "acme" },
      })
    ).status,
  ).toBe(201);
  const t0 = clock.getTime();
  const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const persons = [
    {
      id: 7,
      name: "Lea Ruiz",
      first_name: "Lea",
      last_name: "Ruiz",
      emails: [
        { value: "lea@work.example", primary: false },
        { value: "Lea@Shop.example", primary: true },
      ],
      phones: [{ value: "+1 415 555 0107", primary: true }],
      update_time: at(1),
    },
  ];
  const deals = [
    {
      id: 40,
      title: "Annual plan",
      status: "won",
      value: 1200.5,
      currency: "EUR",
      person_id: 7,
      won_time: at(2),
      update_time: at(2),
    },
    // Won before connecting, edited since: nothing.
    { id: 41, status: "won", value: 10, currency: "EUR", person_id: 7, won_time: at(-900), update_time: at(2) },
    { id: 42, status: "open", value: 99, currency: "EUR", person_id: 7, update_time: at(2) },
    // Won by someone not edited since connecting: they are fetched by id, so the win has an email.
    { id: 43, status: "won", value: 50, currency: "EUR", person_id: 8, won_time: at(3), update_time: at(3) },
  ];
  const old = {
    id: 8,
    name: "Mo Diaz",
    emails: [{ value: "mo@shop.example", primary: true }],
    phones: [],
    update_time: at(-600),
  };
  const asked: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (
      url.origin !== "https://acme.pipedrive.com" ||
      (init!.headers as Record<string, string>)["x-api-token"] !== "pd-token"
    )
      return json({ success: false, error: "unauthorized" }, 401);
    if (url.searchParams.has("ids")) {
      asked.push(`${url.pathname} ids=${url.searchParams.get("ids")}`);
      const ids = url.searchParams.get("ids")!.split(",");
      return json({
        success: true,
        data: [...persons, old].filter((p) => ids.includes(String(p.id))),
        additional_data: { next_cursor: null },
      });
    }
    asked.push(`${url.pathname} ${url.searchParams.get("updated_since")}`);
    const list = url.pathname === "/api/v2/persons" ? persons : url.pathname === "/api/v2/deals" ? deals : undefined;
    if (!list) return json({ success: false, error: "not found" }, 404);
    const from = Date.parse(url.searchParams.get("updated_since")!);
    return json({
      success: true,
      data: list.filter((x) => Date.parse(x.update_time) >= from),
      additional_data: { next_cursor: null },
    });
  };
  setClock(new Date(t0 + 4 * 60_000));
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch });
  await route();

  const lea = (await mia.get(`${w.path}/profiles?pipedrive_id=7`)).body.profile;
  expect(lea.identifiers.map((i: any) => `${i.type}:${i.value}`).sort()).toEqual([
    "email:lea@shop.example",
    "phone:+14155550107",
    "pipedrive_id:7",
  ]);
  const won = (await mia.get(`${w.path}/events?name=Deal%20Won`)).body.events as any[];
  expect(won).toHaveLength(2);
  const mo = (await mia.get(`${w.path}/profiles?pipedrive_id=8`)).body.profile;
  expect(mo.identifiers.map((i: any) => `${i.type}:${i.value}`).sort()).toEqual([
    "email:mo@shop.example",
    "pipedrive_id:8",
  ]);
  const copies = await Promise.all(
    won.map(async (e) => (await mia.get(`${w.path}/events/${e.eventId}`)).body.copies[0]),
  );
  expect(copies.find((c) => c.body.properties.deal_id === "43").profileId).toBe(mo.id);
  const deal = copies.find((c) => c.body.properties.deal_id === "40");
  expect(deal.body).toMatchObject({
    timestamp: new Date(Date.parse(at(2))).toISOString(),
    properties: { deal_id: "40", value: 1200.5, currency: "EUR" },
  });
  expect(deal.profileId).toBe(lea.id);

  // The next pull asks only from the newest change it read.
  setClock(new Date(t0 + 12 * 60_000));
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch });
  expect(asked.slice(-3)).toEqual([`/api/v2/persons ${at(1)}`, `/api/v2/deals ${at(3)}`, "/api/v2/persons ids=8"]);
});

test("B400 an app that takes its time holds up nobody else's, and is read by one at a time", async () => {
  setClock(new Date());
  const slow = await hubspotSource({ deals: false });
  const quick = await hubspotSource({ deals: false }, "pat-2");
  const hs = fakeHubspot();
  const at = new Date(clock.getTime() + 60_000).toISOString();
  hs.contacts.push({ id: "c1", properties: { email: "ann@shop.example", createdate: at, lastmodifieddate: at } });
  setClock(new Date(clock.getTime() + 3 * 60_000));
  let asked = 0;
  let answer!: () => void;
  const wait = new Promise<void>((r) => (answer = r));
  const pulls = startPulls(
    {
      db: h.t.db,
      now: () => clock,
      secretKey: h.secretKey,
      fetch: (async (url: string, init: RequestInit) => {
        if (new Headers(init.headers).get("authorization")?.endsWith("pat-1")) {
          asked++;
          await wait;
        }
        return hs.fetch(url, init);
      }) as typeof fetch,
    },
    50,
  );
  await expect.poll(async () => (await quick.ids()).length, { timeout: 5_000 }).toBe(1);
  // Its time comes again, while the slow one is still on its first.
  setClock(new Date(clock.getTime() + 6 * 60_000));
  hs.contacts[0]!.properties = { ...hs.contacts[0]!.properties, lastmodifieddate: clock.toISOString() };
  await expect.poll(async () => (await quick.ids()).length, { timeout: 5_000 }).toBe(2);
  expect(asked).toBe(1);
  expect(await slow.ids()).toHaveLength(0);
  answer();
  await expect.poll(async () => (await slow.ids()).length, { timeout: 5_000 }).toBeGreaterThan(0);
  await pulls.stop();
});
