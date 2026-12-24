import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { asSystem } from "@olanva/db";
import { catalogue } from "@olanva/catalogue";
import { createIngest } from "@olanva/ingest";
import type { RawLogLine } from "@olanva/spec";
import { bucketLines, fakeVendor, freshBucket, seedSource, testS3, via, type FakeVendor } from "@olanva/testkit";
import {
  deliverDue,
  flushRawLog,
  openLines,
  pollErasures,
  routeBatch,
  runPrivacy,
  runReplay,
  VersionCache,
} from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
const s3 = testS3();
beforeAll(async () => {
  h = await harness();
  vendor = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

// The vendors' deletion APIs, answered here. Everything else goes to the fake vendor.
function vendors() {
  const calls: { url: string; method: string; body: any }[] = [];
  let mixpanelTask = "PENDING";
  const passthrough = via(vendor);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/data-deletions/") || url.includes("/gdpr-delete"))
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith("https://mixpanel.com/api/app/data-deletions/v3.0/?"))
      return Response.json({ status: "ok", results: [{ status: "PENDING", tracking_id: "9912" }] });
    if (url.startsWith("https://mixpanel.com/api/app/data-deletions/v3.0/9912?"))
      return Response.json({ status: "ok", results: { status: mixpanelTask } });
    if (url === "https://api.hubapi.com/crm/v3/objects/contacts/gdpr-delete")
      return new Response(null, { status: 204 });
    return passthrough(input, init);
  };
  return { calls, fetch, finish: () => void (mixpanelTask = "SUCCESS") };
}

// A shop sending to a webhook, Mixpanel and HubSpot, with its raw log in a bucket.
async function shop() {
  const w = await h.workspace({ mia: { role: "owner" }, pia: { role: "privacy" }, vic: { role: "viewer" } });
  const mia = w.users.mia!;
  expect(
    (await mia.put(`${w.path}/connections/mp`, { module: "mixpanel", secrets: { gdprToken: "mp-gdpr" } })).status,
  ).toBe(200);
  expect(
    (await mia.put(`${w.path}/connections/hs`, { module: "hubspot", secrets: { accessToken: "pat-1" } })).status,
  ).toBe(200);
  await mia.put(`${w.path}/draft`, {
    config: {
      v: 1,
      destinations: {
        hook: { module: "webhook", settings: { url: vendor.url } },
        mp: { module: "mixpanel", settings: { token: "mp-project" }, connection: "mp" },
        crm: { module: "hubspot", settings: {}, connection: "hs" },
      },
    },
  });
  expect((await mia.post(`${w.path}/publish`)).status).toBe(200);
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const bucket = await freshBucket(s3);
  const v = vendors();
  const versions = new VersionCache(h.t.db);
  const deps = async () => {
    await versions.refresh();
    return {
      db: h.t.db,
      versions,
      catalogue,
      now: () => new Date(),
      secretKey: h.secretKey,
      fetch: v.fetch,
      s3,
      bucket,
    };
  };
  const ingest = createIngest(h.t.db);
  const collect = (batch: object[]) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: web.writeKey, batch }),
    });
  const route = async () => {
    const d = await deps();
    while ((await routeBatch(d)) > 0);
  };
  const deliver = async () => {
    const d = await deps();
    while ((await deliverDue(d)) > 0);
  };
  const lines = async () => {
    await flushRawLog({ db: h.t.db, s3, bucket, instance: "test" });
    return (await bucketLines<RawLogLine>(s3, bucket, `raw/ws=${w.ws}/`)).flatMap((f) => f.lines);
  };
  const ask = async (kind: "erase" | "export", type: string, value: string) => {
    const r = await w.users.pia!.post(`${w.path}/privacy/requests`, { kind, type, value });
    expect(r.status).toBe(202);
    await runPrivacy(await deps());
    return (await w.users.pia!.get(`${w.path}/privacy/requests/${r.body.request.id}`)).body.request;
  };
  const count = async (table: string, where: string) =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ n: number }>(
          sql.raw(`select count(*)::int as n from ${table} where workspace_id = '${w.ws}' and ${where}`),
        ),
      )
    ).rows[0]!.n;
  return { ...w, mia, web, bucket, v, deps, collect, route, deliver, lines, ask, count };
}

const jo = [
  {
    type: "identify",
    messageId: "jo-1",
    anonymousId: "a-jo",
    userId: "u-jo",
    traits: { email: "jo@shop.example", phone: "+44 20 7946 0000", firstName: "Jo" },
    context: { clickIds: { gclid: "G-JO" } },
  },
  {
    type: "track",
    event: "Order Completed",
    messageId: "jo-2",
    anonymousId: "a-jo",
    userId: "u-jo",
    properties: { order_id: "o1", total: 30 },
  },
];
const ann = [{ type: "identify", messageId: "ann-1", anonymousId: "a-ann", traits: { email: "ann@shop.example" } }];

test("B90 B92 erasing a person by any identifier removes them everywhere, asks every destination, and keeps only hashes", async () => {
  const s = await shop();
  expect((await s.collect([...jo, ...ann])).status).toBe(200);
  await s.route();
  // Her tablet, first a stranger, then merged into her when she signs in on it.
  expect(
    (await s.collect([{ type: "track", event: "Product Viewed", messageId: "jo-t1", anonymousId: "a-jo-tablet" }]))
      .status,
  ).toBe(200);
  await s.route();
  expect(
    (await s.collect([{ type: "identify", messageId: "jo-t2", anonymousId: "a-jo-tablet", userId: "u-jo" }])).status,
  ).toBe(200);
  await s.route();
  await s.deliver();
  expect((await s.mia.get(`${s.path}/profiles?email=jo@shop.example`)).status).toBe(200);

  // Where else she is kept in the clear: a refused link, what HubSpot was last sent, a CRM
  // record's consent, and the samples of a rejected record and a plan violation.
  await asSystem(h.t.db, async (tx) => {
    const now = new Date().toISOString();
    await tx.execute(
      sql`insert into refused_links (workspace_id, a_type, a_value, b_type, b_value, reason, first_event_id, last_seen_at) values (${s.ws}, 'user_id', 'u-jo', 'user_id', 'u-other', 'limit', 'x', ${now})`,
    );
    await tx.execute(
      sql`insert into destination_values (workspace_id, destination, key, values, updated_at) values (${s.ws}, 'crm', 'contact:jo@shop.example', '{}', ${now})`,
    );
    await tx.execute(
      sql`insert into source_records (workspace_id, source_id, record, consent) values (${s.ws}, ${s.web.sourceId}, 'contact:801', '{}')`,
    );
    await tx.execute(
      sql`insert into source_rejections (workspace_id, source_id, reason, count, last_seen_at, sample) values (${s.ws}, ${s.web.sourceId}, 'bad email', 1, ${now}, '{"email":"jo@shop.example"}')`,
    );
    await tx.execute(
      sql`insert into violations (workspace_id, event, rule, day, action, message, sample, last_seen_at) values (${s.ws}, 'Order Completed', 'r', ${now.slice(0, 10)}, 'flag', 'm', '{"userId":"u-jo"}', ${now})`,
    );
    await tx.execute(
      sql`insert into identifiers (workspace_id, type, value, profile_id, first_seen, last_seen) select workspace_id, 'hubspot_id', '801', profile_id, first_seen, last_seen from identifiers where workspace_id = ${s.ws} and value = 'u-jo'`,
    );
  });

  // Only owners and privacy users erase.
  expect(
    (await s.users.vic!.post(`${s.path}/privacy/requests`, { kind: "erase", type: "email", value: "jo@shop.example" }))
      .status,
  ).toBe(403);
  const done = await s.ask("erase", "email", " Jo@Shop.example ");
  expect(done.status).toBe("done");
  expect(done.report.identifiers).toBe(6);
  expect(done.report.destinations).toEqual([
    { destination: "crm", title: "HubSpot", status: "confirmed", message: "deleted the contact for good" },
    { destination: "hook", title: "Webhook", status: "not offered" },
    { destination: "mp", title: "Mixpanel", status: "requested", ref: "9912", message: "task 9912" },
  ]);
  const [hubspot, mixpanel] = s.v.calls;
  expect(mixpanel).toMatchObject({
    method: "POST",
    body: {
      compliance_type: "GDPR",
      distinct_ids: expect.arrayContaining(["u-jo", "$device:a-jo", "$device:a-jo-tablet"]),
    },
  });
  expect(mixpanel!.url).toContain("token=mp-project");
  expect(hubspot).toMatchObject({ method: "POST", body: { objectId: "jo@shop.example", idProperty: "email" } });

  // Gone from the profile store, the event store and the delivery log. Ann is untouched.
  for (const id of ["email=jo@shop.example", "user_id=u-jo", "anonymous_id=a-jo", "anonymous_id=a-jo-tablet"])
    expect((await s.mia.get(`${s.path}/profiles?${id}`)).status).toBe(404);
  expect((await s.mia.get(`${s.path}/profiles?email=ann@shop.example`)).status).toBe(200);
  expect(await s.count("events", "anonymous_id like 'a-jo%'")).toBe(0);
  expect(await s.count("deliveries", "event_id like 'jo-%'")).toBe(0);
  expect(await s.count("traits", "value::text like '%Jo%'")).toBe(0);
  expect(await s.count("profile_click_ids", "true")).toBe(0);
  expect(await s.count("rollups", "event = 'Order Completed'")).toBe(0);
  expect(await s.count("suppressions", "true")).toBe(6);
  expect(await s.count("refused_links", "true")).toBe(0);
  expect(await s.count("destination_values", "true")).toBe(0);
  expect(await s.count("source_records", "true")).toBe(0);
  expect(await s.count("source_rejections", "sample is not null")).toBe(0);
  expect(await s.count("violations", "sample::text like '%u-jo%'")).toBe(0);

  // Nothing kept names her: not the request, the suppressions or the audit log.
  const kept = await asSystem(h.t.db, (tx) =>
    tx.execute<{ t: string }>(
      sql`select (select coalesce(json_agg(p), '[]') from privacy_requests p where workspace_id = ${s.ws})::text || (select json_agg(x) from suppressions x where workspace_id = ${s.ws})::text || (select json_agg(a) from audit_log a where workspace_id = ${s.ws} and action like 'privacy.%')::text as t`,
    ),
  );
  for (const v of ["jo@shop.example", "u-jo", "a-jo", "20 7946 0000", "2079460000"])
    expect(kept.rows[0]!.t).not.toContain(v);

  // B92: confirmed when Mixpanel says its task is done.
  s.v.finish();
  await pollErasures(await s.deps());
  const later = (await s.users.pia!.get(`${s.path}/privacy/requests/${done.id}`)).body.request;
  expect(later.report.destinations.map((d: any) => d.status)).toEqual(["confirmed", "not offered", "confirmed"]);
});

test("B93 after erasure the person's raw log lines read without their personal fields, and replay sends none of them", async () => {
  const s = await shop();
  await s.mia.put(`${s.path}/draft`, {
    config: {
      v: 1,
      plan: { "Order Completed": { personal: ["properties.gift_note"] } },
      destinations: { hook: { module: "webhook", settings: { url: vendor.url } } },
    },
  });
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const from = new Date(Date.now() - 60_000).toISOString();
  const order = { ...jo[1]!, properties: { ...jo[1]!.properties, gift_note: "for Mum, 4 Elm Road" } };
  expect((await s.collect([jo[0]!, order, ...ann])).status).toBe(200);
  await s.route();
  const before = await s.lines();
  const raw = JSON.stringify(before);
  for (const v of ["jo@shop.example", "u-jo", "Elm Road", "20 7946 0000", "2079460000"]) expect(raw).not.toContain(v);
  const read = async () => asSystem(h.t.db, (tx) => openLines(tx, s.ws, before));
  expect((await read()).map((o) => o.erased)).toEqual([false, false, false]);
  expect((await read())[1]!.event).toMatchObject({ userId: "u-jo", properties: { gift_note: "for Mum, 4 Elm Road" } });

  await s.ask("erase", "user_id", "u-jo");
  const after = await read();
  expect(after.map((o) => o.erased)).toEqual([true, true, false]);
  // Nothing left that leads to her: no ids, no traits, no click ids.
  expect(after[0]!.event).toEqual({ type: "identify", messageId: "jo-1", traits: {}, context: {} });
  expect(after[1]!.event).not.toHaveProperty("properties.gift_note");
  expect(after[2]!.event).toMatchObject({ traits: { email: "ann@shop.example" } });

  vendor.requests.length = 0;
  const replay = await s.mia.post(`${s.path}/replays`, {
    destinations: ["hook"],
    mode: "range",
    from,
    to: new Date(Date.now() + 60_000).toISOString(),
    force: true,
  });
  await runReplay(await s.deps());
  await s.deliver();
  const report = (await s.mia.get(`${s.path}/replays/${replay.body.replay.id}`)).body.replay.report;
  expect(report).toMatchObject({ erased: 2, resent: 1 });
  // The hook's alone, as other tools' deletion calls can still be on their way here.
  const hooked = vendor.requests.filter((r) => r.path === "/hook");
  expect(hooked.flatMap((r) => r.body.batch.map((e: any) => e.messageId))).toEqual(["ann-1"]);
});

test("B91 an erased person's events are dropped from the browser, connectors and CSV, and what was queued or pending before never sends", async () => {
  const s = await shop();
  const mia = s.mia;
  expect(
    (
      await mia.put(`${s.path}/connections/forms`, {
        module: "signed-webhook",
        secrets: { signingSecret: "whsec-forms" },
      })
    ).status,
  ).toBe(200);
  const forms = await mia.post(`${s.path}/sources`, {
    name: "forms",
    type: "connector",
    module: "signed-webhook",
    connection: "forms",
    settings: { header: "x-sig", event: "Form Submitted", id: "id", email: "email" },
  });
  expect(forms.status).toBe(201);

  // Routed, with its delivery still pending, and one more still in the queue.
  expect((await s.collect([jo[0]!])).status).toBe(200);
  await s.route();
  expect(await s.count("deliveries", "event_id = 'jo-1' and status = 'pending'")).toBeGreaterThan(0);
  expect((await s.collect([jo[1]!])).status).toBe(200);
  await s.ask("erase", "email", "jo@shop.example");

  vendor.requests.length = 0;
  // A new visit that says who she is, a form she fills in, and a file with her in it.
  expect(
    (
      await s.collect([
        { type: "identify", messageId: "jo-3", anonymousId: "a-jo-phone", traits: { email: "JO@shop.example" } },
      ])
    ).status,
  ).toBe(200);
  const hook = JSON.stringify({ id: "f-1", email: "jo@shop.example" });
  const signed = await createIngest(h.t.db, { secretKey: h.secretKey }).request(`/v1/hooks/${forms.body.source.id}`, {
    method: "POST",
    headers: { "x-sig": createHmac("sha256", "whsec-forms").update(hook).digest("hex") },
    body: hook,
  });
  expect(signed.status).toBe(200);
  const csv = await mia.post(`${s.path}/imports`, {
    csv: "email\njo@shop.example\nkim@shop.example\n",
    spec: { type: "identify", columns: { email: "email" }, basis: { kind: "contract", purposes: ["marketing"] } },
    confirmed: true,
  });
  expect(csv.status).toBe(200);

  // Only Kim is queued, and nothing new reaches the raw log for Jo.
  const queued = await asSystem(h.t.db, (tx) =>
    tx.execute<{ body: any }>(sql`select body from ingest_queue where workspace_id = ${s.ws} order by id`),
  );
  expect(queued.rows.map((r) => r.body.traits?.email ?? r.body.messageId)).toEqual(["jo-2", "kim@shop.example"]);
  // The two from before she asked, and Kim's.
  expect((await s.lines()).map((l) => l.id).sort()).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), "jo-1", "jo-2"]);
  await s.route();
  await s.deliver();
  expect(await s.count("events", "event_id = 'jo-2'")).toBe(0);
  expect(vendor.requests.flatMap((r) => r.body?.batch ?? []).map((e: any) => e.messageId ?? e.traits?.email)).toEqual([
    expect.not.stringMatching(/^jo/),
  ]);
  // Counted where they were dropped: three at the door, one at the router.
  const dropped = await asSystem(h.t.db, (tx) =>
    tx.execute<{ n: number }>(sql`select sum(suppressed)::int as n from source_days where workspace_id = ${s.ws}`),
  );
  expect(dropped.rows[0]!.n).toBe(4);
  const formsDays = (await mia.get(`${s.path}/sources/${forms.body.source.id}/health`)).body.days;
  expect(formsDays.map((d: any) => d.suppressed)).toEqual([1]);
});

test("B94 an export by any identifier holds the person's profile, consent, sends and every raw log event, handed over once", async () => {
  const s = await shop();
  // From the SDK with no ol_id cookie, so the anonymous id is the page's own and never links (B5).
  const consent = { purposes: ["analytics", "marketing"], signals: { answered: true } };
  const withConsent = (e: any) => ({ ...e, context: { ...e.context, consent } });
  expect((await s.collect([...jo.map(withConsent), ...ann])).status).toBe(200);
  await s.route();
  await s.deliver();
  await s.lines();

  // One that reads for a long time holds up nobody's erasure.
  const slow = await s.users.pia!.post(`${s.path}/privacy/requests`, {
    kind: "export",
    type: "email",
    value: "x@y.example",
  });
  const never = new Proxy(s3, { get: (on, k) => (k === "send" ? () => new Promise(() => {}) : Reflect.get(on, k)) });
  void runPrivacy({ ...(await s.deps()), s3: never }, "export");
  const status = async (id: string) => (await s.users.pia!.get(`${s.path}/privacy/requests/${id}`)).body.request.status;
  await expect.poll(() => status(slow.body.request.id)).toBe("running");
  const erasure = await s.users.pia!.post(`${s.path}/privacy/requests`, {
    kind: "erase",
    type: "email",
    value: "ann@shop.example",
  });
  await runPrivacy(await s.deps(), "erase");
  expect(await status(erasure.body.request.id)).toBe("done");

  const r = await s.ask("export", "phone", "+44 20 7946 0000");
  expect(r).toMatchObject({ kind: "export", status: "done", file: true, report: { events: 2 } });
  const got = await s.users.pia!.get(`${s.path}/privacy/requests/${r.id}/file`);
  expect(got.status).toBe(200);
  const file = got.body;
  expect(file.identifiers.map((i: any) => `${i.type}:${i.value}`).sort()).toEqual([
    "email:jo@shop.example",
    "phone:+442079460000",
    "user_id:u-jo",
  ]);
  expect(file.traits).toEqual(expect.arrayContaining([expect.objectContaining({ name: "firstName", value: "Jo" })]));
  expect(file.clickIds).toEqual([expect.objectContaining({ type: "gclid", value: "G-JO" })]);
  expect(file.consent.map((c: any) => [c.purpose, c.granted])).toEqual(expect.arrayContaining([["marketing", true]]));
  expect(new Set(file.sends.map((x: any) => x.destination))).toEqual(new Set(["hook", "mp", "crm"]));
  // The raw log's events, personal fields readable, and nobody else's.
  expect(file.events.map((e: any) => e.messageId).sort()).toEqual(["jo-1", "jo-2"]);
  expect(file.events.find((e: any) => e.messageId === "jo-1")).toMatchObject({
    userId: "u-jo",
    traits: { email: "jo@shop.example" },
  });

  // Handed over once.
  expect((await s.users.pia!.get(`${s.path}/privacy/requests/${r.id}/file`)).status).toBe(409);
  expect((await s.users.vic!.get(`${s.path}/privacy/requests/${r.id}`)).status).toBe(403);
});

test("B93 B94 on a shared device each line belongs to the person its event resolves to", async () => {
  const s = await shop();
  // Bo's laptop. Jo signs in on it once, and the link to Bo is refused (one user id a person).
  expect(
    (
      await s.collect([
        {
          type: "identify",
          messageId: "bo-1",
          anonymousId: "a-shared",
          userId: "u-bo",
          traits: { email: "bo@shop.example" },
        },
      ])
    ).status,
  ).toBe(200);
  await s.route();
  expect(
    (
      await s.collect([
        {
          type: "identify",
          messageId: "jo-1",
          anonymousId: "a-shared",
          userId: "u-jo",
          traits: { email: "jo@shop.example" },
        },
      ])
    ).status,
  ).toBe(200);
  await s.route();
  const lines = await s.lines();

  const bo = await s.ask("export", "user_id", "u-bo");
  const file = (await s.users.pia!.get(`${s.path}/privacy/requests/${bo.id}/file`)).body;
  expect(file.events.map((e: any) => e.messageId)).toEqual(["bo-1"]);
  expect(new Set(file.sends.map((x: any) => x.eventId))).toEqual(new Set(["bo-1"]));

  await s.ask("erase", "email", "jo@shop.example");
  const read = await asSystem(h.t.db, (tx) => openLines(tx, s.ws, lines));
  expect(read.map((o) => [o.line.id, o.erased])).toEqual([
    ["bo-1", false],
    ["jo-1", true],
  ]);
  expect((await s.mia.get(`${s.path}/profiles?user_id=u-bo`)).status).toBe(200);
  expect(await s.count("events", "event_id = 'bo-1'")).toBe(1);
});

test("B90 a person who never got a profile is still erased from the event store by their ids", async () => {
  const s = await shop();
  // HubSpot, since turned off, may still hold what it was sent.
  await s.mia.put(`${s.path}/draft`, {
    config: {
      v: 1,
      destinations: {
        hook: { module: "webhook", settings: { url: vendor.url } },
        old: { module: "hubspot", settings: {}, connection: "hs", enabled: false },
      },
    },
  });
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  // Signed in, without the purpose identity runs on, so nothing links and no profile is made.
  const consent = { purposes: ["marketing"], signals: { answered: true } };
  expect(
    (
      await s.collect([
        {
          type: "track",
          event: "Order Completed",
          messageId: "kim-1",
          anonymousId: "a-kim",
          userId: "u-kim",
          context: { consent },
        },
      ])
    ).status,
  ).toBe(200);
  await s.route();
  expect(await s.count("events", "user_id = 'u-kim'")).toBe(1);
  const done = await s.ask("erase", "user_id", "u-kim");
  expect(done.report).toMatchObject({ profile: null, identifiers: 1 });
  expect(done.report.destinations.map((d: any) => [d.destination, d.status])).toEqual([
    ["hook", "not offered"],
    ["old", "confirmed"],
  ]);
  expect(await s.count("events", "user_id = 'u-kim'")).toBe(0);
  expect(await s.count("deliveries", "event_id = 'kim-1'")).toBe(0);
});
