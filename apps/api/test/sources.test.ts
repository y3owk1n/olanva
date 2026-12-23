import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { adCosts, asSystem } from "@olanva/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { deriveEventId } from "@olanva/ids";
import { fakeVendor, seedSource, via, type FakeVendor } from "@olanva/testkit";
import { checkAlerts, deliverDue, pullSources, routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
let clock = new Date();
beforeAll(async () => {
  vendor = await fakeVendor();
  h = await harness(() => clock, via(vendor));
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

// Routes until the queue is empty, then sends what is due.
async function route(fetch?: typeof globalThis.fetch) {
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const deps = { db: h.t.db, versions, catalogue, now: () => clock, secretKey: h.secretKey, ...(fetch && { fetch }) };
  while ((await routeBatch(deps)) > 0);
  while ((await deliverDue(deps)) > 0);
}

// A shop with a form tool that signs its webhooks like Typeform: "sha256=" and base64.
const SETTINGS = {
  header: "typeform-signature",
  prefix: "sha256=",
  encoding: "base64",
  event: "Form Submitted",
  id: "event_id",
  email: "form_response.answers.email",
  properties: "form_response",
};

async function forms(w?: Awaited<ReturnType<typeof h.workspace>>, name = "forms", extra: object = {}) {
  w ??= await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  if (name === "forms")
    expect(
      (
        await mia.put(`${w.path}/connections/typeform`, {
          module: "signed-webhook",
          secrets: { signingSecret: "whsec-forms" },
        })
      ).status,
    ).toBe(200);
  const made = await mia.post(`${w.path}/sources`, {
    name,
    type: "connector",
    module: "signed-webhook",
    connection: "typeform",
    settings: { ...SETTINGS, ...extra },
  });
  expect(made.status).toBe(201);
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  const send = (body: string, signature?: string) =>
    ingest.request(`/v1/hooks/${made.body.source.id}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature !== undefined && { "typeform-signature": signature }),
      },
      body,
    });
  const sign = (body: string, secret = "whsec-forms") =>
    `sha256=${createHmac("sha256", secret).update(body).digest("base64")}`;
  const signed = (body: object) => send(JSON.stringify(body), sign(JSON.stringify(body)));
  const health = async () => (await mia.get(`${w.path}/sources/${made.body.source.id}/health`)).body;
  return { ...w, mia, id: made.body.source.id as string, send, sign, signed, health };
}

test("B180 a webhook source takes only what the vendor signed, and records each refusal", async () => {
  const s = await forms();
  const body = JSON.stringify({
    event_id: "ev-1",
    form_response: { form_id: "f1", answers: { email: "ann@shop.example" } },
  });

  expect((await s.send(body)).status).toBe(401);
  expect((await s.send(body, s.sign(body, "someone-else"))).status).toBe(401);
  expect((await s.send(body.replace("ann", "bob"), s.sign(body))).status).toBe(401);
  expect((await s.send(body, s.sign(body))).status).toBe(200);
  // The vendor retrying the same delivery is the same event.
  expect((await s.send(body, s.sign(body))).status).toBe(200);
  await route();

  const listed = (await s.mia.get(`${s.path}/events?name=${encodeURIComponent("Form Submitted")}`)).body.events;
  expect(listed).toHaveLength(1);
  const detail = (await s.mia.get(`${s.path}/events/${listed[0].eventId}`)).body;
  expect(detail.copies[0].body).toMatchObject({
    type: "track",
    event: "Form Submitted",
    properties: { form_id: "f1" },
    context: { traits: { email: "ann@shop.example" } },
  });
  expect((await s.mia.get(`${s.path}/profiles?email=ann@shop.example`)).status).toBe(200);

  const { rejections } = await s.health();
  expect(rejections.map((r: any) => [r.reason, r.count, r.sample])).toEqual(
    expect.arrayContaining([
      ["unsigned", 1, null],
      ["bad signature", 2, null],
    ]),
  );
  expect(rejections).toHaveLength(2);
});

test("B189 a source shows its last good webhook, what it received and rejected and why, and alerts after a silence", async () => {
  const s = await forms();
  const good = JSON.stringify({ event_id: "ev-2", form_response: { answers: { email: "cy@shop.example" } } });
  const noId = JSON.stringify({ form_response: { answers: {} } });
  await s.send(good, s.sign(good));
  // Signed but unreadable: answered 2xx, since sending it again would not help.
  const r = await s.send(noId, s.sign(noId));
  expect(r.status).toBe(200);
  await s.send(good);

  const health = await s.health();
  expect(health.lastOkAt).toBe(clock.toISOString());
  expect(health.days).toEqual([
    { day: clock.toISOString().slice(0, 10), received: 3, rejected: 2, suppressed: 0, bots: 0, own: 0 },
  ]);
  expect(health.rejections.find((x: any) => x.reason === "no id at the id path")).toMatchObject({
    count: 1,
    sample: noId,
  });

  expect(
    (await s.mia.post(`${s.path}/alert-rules`, { name: "Typo", kind: "silence", source: "froms", window: "6h" }))
      .status,
  ).toBe(400);
  expect(
    (await s.mia.post(`${s.path}/alert-rules`, { name: "Forms quiet", kind: "silence", source: "forms", window: "6h" }))
      .status,
  ).toBe(201);
  const alerting = { db: h.t.db, now: () => clock, secretKey: h.secretKey };
  await checkAlerts(alerting);
  expect((await s.mia.get(`${s.path}/alerts`)).body.alerts).toEqual([]);
  clock = new Date(clock.getTime() + 7 * 3_600_000);
  await checkAlerts(alerting);
  expect((await s.mia.get(`${s.path}/alerts`)).body.alerts.map((a: any) => a.message)).toEqual([
    "Nothing has come from forms in the last 6 hours",
  ]);
});

test("B342 a removed source brings nothing in, keeps what it brought, loses its key, and only one with no key can be put back", async () => {
  const s = await forms();
  const names = async () => (await s.mia.get(`${s.path}/sources`)).body.sources.map((x: any) => x.name);
  const lead = (id: string) => ({ event_id: id, form_response: { answers: { email: "di@shop.example" } } });
  expect((await s.signed(lead("ev-3"))).status).toBe(200);
  await route();
  const kept = () =>
    asSystem(h.t.db, (tx) =>
      tx.execute<{ name: string }>(
        sql`select name from events where workspace_id = ${s.ws} and source_id = ${s.id} and type = 'track'`,
      ),
    ).then((r) => r.rows.length);
  expect(await kept()).toBe(1);
  expect(
    (await s.mia.post(`${s.path}/alert-rules`, { name: "Forms quiet", kind: "silence", source: "forms", window: "6h" }))
      .status,
  ).toBe(201);

  // What would change is said first.
  const told = async () => (await s.mia.get(`${s.path}/sources/${s.id}/removal`)).body;
  expect(await told()).toEqual({
    lastDay: 1,
    alone: [],
    alerts: ["Forms quiet"],
    tools: [],
    onPage: [],
    waits: null,
    keyed: true,
  });

  // An event that waits for its copy holds it.
  const plan = (body: object) => s.mia.put(`${s.path}/draft`, { config: { v: 1, plan: body } });
  await plan({ "Form Submitted": { routeFrom: "forms" } });
  expect((await told()).waits).toBe("Form Submitted");
  expect((await s.mia.del(`${s.path}/sources/${s.id}`)).body.error.message).toBe(
    "Form Submitted is taken from forms. Pick another source for it under Tracking and publish, then remove this one",
  );
  await plan({});
  expect((await s.mia.del(`${s.path}/sources/${s.id}`)).status).toBe(204);

  expect(await names()).toEqual([]);
  expect((await s.signed(lead("ev-4"))).status).toBe(404);
  expect(await kept()).toBe(1);
  expect((await s.mia.get(`${s.path}/connections`)).body.connections).toEqual([]);
  expect((await s.mia.get(`${s.path}/alerts`)).body.rules).toEqual([]);
  expect((await s.mia.get(`${s.path}/sources`)).body.removed).toMatchObject([
    { id: s.id, name: "forms", canReturn: false },
  ]);
  expect((await s.mia.post(`${s.path}/sources/${s.id}/back`)).status).toBe(409);

  // A website has no key to lose.
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], s.ws, "web");
  const visit = () =>
    createIngest(h.t.db, { now: () => clock }).request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: web.writeKey, batch: [{ type: "page", anonymousId: "a1" }] }),
    });
  expect((await visit()).status).toBe(200);
  expect((await s.mia.del(`${s.path}/sources/${web.sourceId}`)).status).toBe(204);
  expect((await visit()).status).toBe(401);
  expect((await s.mia.post(`${s.path}/sources/${web.sourceId}/back`)).status).toBe(204);
  expect((await visit()).status).toBe(200);
  expect(await names()).toEqual(["web"]);
});

test("B342 an ad account's costs stay when it is removed, unless it was the wrong one", async () => {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  const account = async (name: string) => {
    expect(
      (
        await mia.put(`${w.path}/connections/${name}`, {
          module: "tiktok-ads-spend",
          secrets: { accessToken: "tt-token" },
        })
      ).status,
    ).toBe(200);
    const { body } = await mia.post(`${w.path}/sources`, {
      name,
      type: "connector",
      module: "tiktok-ads-spend",
      connection: name,
      settings: { advertiserId: "1234567890" },
    });
    await asSystem(h.t.db, (tx) =>
      tx.insert(adCosts).values({
        workspaceId: w.ws,
        sourceId: body.source.id,
        platform: "tiktok",
        channel: "Paid social",
        day: clock.toISOString().slice(0, 10),
        campaignId: name,
        campaign: name,
        spend: 5,
        currency: "USD",
      }),
    );
    return body.source.id as string;
  };
  const [right, wrong] = [await account("right"), await account("wrong")];
  expect((await mia.del(`${w.path}/sources/${right}`)).status).toBe(204);
  expect((await mia.del(`${w.path}/sources/${wrong}?costs=remove`)).status).toBe(204);
  const left = await asSystem(h.t.db, (tx) =>
    tx
      .select({ campaign: adCosts.campaign })
      .from(adCosts)
      .where(sql`${adCosts.workspaceId} = ${w.ws}`),
  );
  expect(left).toEqual([{ campaign: "right" }]);
});

test("B345 a paused source takes nothing in and still answers, raises no alarm, and goes on with its key", async () => {
  const s = await forms();
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], s.ws, "web");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const visit = (id: string) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: web.writeKey, batch: [{ type: "page", messageId: id, anonymousId: "a1" }] }),
    });
  const sdk = async () => (await ingest.request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  const pause = async (paused: boolean) => {
    for (const id of [s.id, web.sourceId])
      expect((await s.mia.patch(`${s.path}/sources/${id}`, { paused })).status).toBe(200);
  };
  const lead = (id: string) => ({ event_id: id, form_response: { answers: { email: "ed@shop.example" } } });
  const came = async () => (
    await route(),
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ n: number }>(sql`select count(*)::int as n from events where workspace_id = ${s.ws}`),
      )
    ).rows[0]!.n
  );
  await s.mia.post(`${s.path}/alert-rules`, { name: "Forms quiet", kind: "silence", source: "forms", window: "6h" });
  await s.signed(lead("p1"));
  await visit("v1");
  const before = await came();

  await pause(true);
  expect((await s.signed(lead("p2"))).status).toBe(200);
  expect((await visit("v2")).status).toBe(200);
  expect(await came()).toBe(before);
  expect(await sdk()).toBe("/* olanva: paused */\n");
  const alarms = async () => (
    await checkAlerts({ db: h.t.db, now: () => clock, secretKey: h.secretKey }),
    (await s.mia.get(`${s.path}/alerts`)).body.alerts.length
  );
  clock = new Date(clock.getTime() + 7 * 3_600_000);
  expect(await alarms()).toBe(0);

  await pause(false);
  expect(await alarms()).toBe(0);
  expect((await s.signed(lead("p3"))).status).toBe(200);
  expect((await visit("v3")).status).toBe(200);
  expect(await came()).toBeGreaterThan(before);
  expect(await sdk()).toContain(s.ws);
});

test("B344 two shops of one kind keep their orders and customers apart, and one connected again goes on as it was", async () => {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  let n = 0;
  const shop = async (name: string) => {
    const connection = `woo-${++n}`;
    expect(
      (await mia.put(`${w.path}/connections/${connection}`, { module: "woocommerce", secrets: { webhookSecret: "s" } }))
        .status,
    ).toBe(200);
    return mia.post(`${w.path}/sources`, { name, type: "connector", module: "woocommerce", connection });
  };
  const order = async (id: string, email: string) => {
    const body = JSON.stringify({
      id: 101,
      status: "processing",
      total: "20.00",
      currency: "USD",
      customer_id: 5,
      billing: { email },
    });
    const res = await ingest.request(`/v1/hooks/${id}`, {
      method: "POST",
      headers: {
        "x-wc-webhook-topic": "order.updated",
        "x-wc-webhook-signature": createHmac("sha256", "s").update(body).digest("base64"),
      },
      body,
    });
    expect(res.status).toBe(200);
    await route();
  };
  const kept = async () =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ order_id: string; people: number; ids: number }>(
          sql`select order_id, count(distinct profile_id)::int as people, count(distinct event_id)::int as ids from events where workspace_id = ${w.ws} and name = 'Order Completed' group by 1 order by 1`,
        ),
      )
    ).rows;

  const first = (await shop("north")).body.source.id;
  expect((await shop("north")).body.error.message).toBe("there is already a source called north. Pick another name");
  const second = (await shop("south")).body.source.id;
  await order(first, "ann@shop.example");
  await order(second, "bo@shop.example");
  expect(await kept()).toEqual([
    { order_id: "101", people: 1, ids: 1 },
    { order_id: "south-101", people: 1, ids: 1 },
  ]);
  const people = await asSystem(h.t.db, (tx) =>
    tx.execute<{ n: number }>(
      sql`select count(*)::int as n from profiles where workspace_id = ${w.ws} and merged_into is null`,
    ),
  );
  expect(people.rows[0]!.n).toBe(2);

  for (const id of [first, second]) expect((await mia.del(`${w.path}/sources/${id}`)).status).toBe(204);
  const again = (await shop("north")).body.source.id;
  await order(again, "ann@shop.example");
  expect((await kept())[0]).toEqual({ order_id: "101", people: 1, ids: 1 });
});

test("B343 a tool takes events only from the sites and sources ticked for it, on the page and from the server", async () => {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://north.example", "https://www.south.example"], w.ws, "web");
  const till = await seedSource(h.t.db, "server", [], w.ws, "till");
  const destinations = {
    north: {
      module: "webhook",
      settings: { url: "https://hooks.north.example/in" },
      purposes: [],
      from: ["site:north.example", "source:till"],
    },
    pixel: {
      module: "tiktok",
      connection: "tt",
      settings: { pixelCode: "C9ABCDEF1234567890" },
      purposes: [],
      events: { "*": { path: "both" } },
      from: ["site:south.example"],
    },
  };
  await mia.put(`${w.path}/connections/tt`, { module: "tiktok", secrets: { accessToken: "tt".padEnd(30, "x") } });
  expect((await mia.put(`${w.path}/draft`, { config: { v: 1, destinations } })).status).toBe(200);
  expect((await mia.post(`${w.path}/publish`)).body).not.toHaveProperty("error");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const page = (id: string, url: string) => ({
    type: "track",
    event: "Lead Created",
    messageId: id,
    anonymousId: id,
    context: { page: { url } },
  });
  await ingest.request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://north.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [page("n1", "https://north.example/a"), page("s1", "https://www.south.example/a")],
    }),
  });
  const server = { type: "track", event: "Lead Created", anonymousId: "x" };
  await ingest.request("/v1/batch", {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${till.writeKey}:${till.secret}`)}` },
    body: JSON.stringify({
      batch: [
        { ...server, messageId: "t1" },
        { ...server, messageId: "t2", context: { page: { url: "https://south.example/" } } },
      ],
    }),
  });
  await route(via(vendor));
  const got = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ destination: string; event_id: string }>(
        sql`select distinct destination, event_id from deliveries where workspace_id = ${w.ws} order by 1, 2`,
      ),
    )
  ).rows.map((r) => `${r.destination} ${r.event_id}`);
  expect(got).toEqual(["north n1", "north t1", "north t2", "pixel s1", "pixel t2"]);
  // B342: what leans on the website is named before it is removed.
  expect((await mia.get(`${w.path}/sources/${web.sourceId}/removal`)).body).toMatchObject({
    alone: [],
    tools: ["TikTok"],
    keyed: false,
  });
  const { notSent } = (await mia.get(`${w.path}/events/s1`)).body;
  expect(notSent).toContainEqual(expect.objectContaining({ destination: "north", why: "elsewhere" }));
  // The page is told which site the pixel is for.
  expect(await (await ingest.request(`/v1/sdk.js?k=${web.writeKey}`)).text()).toContain(
    '\\"sites\\":[\\"south.example\\"]',
  );
});

test("B210 two connector sources with the same record id make two events, and a person known only by email reaches a vendor keyed by id", async () => {
  const a = await forms();
  const b = await forms(a, "quiz");
  const ph = { module: "posthog", settings: { host: new URL(vendor.url).origin, apiKey: "phc_test" } };
  expect((await a.mia.put(`${a.path}/draft`, { config: { v: 1, destinations: { ph } } })).status).toBe(200);
  expect((await a.mia.post(`${a.path}/publish`)).status).toBe(200);
  const sent = vendor.requests.length;
  const body = { event_id: "1", form_response: { answers: { email: "dee@shop.example" } } };
  await a.signed(body);
  await b.signed(body);
  await route();

  const listed = (await a.mia.get(`${a.path}/events?name=${encodeURIComponent("Form Submitted")}`)).body.events;
  expect(new Set(listed.map((e: any) => e.eventId)).size).toBe(2);
  const profile = (await a.mia.get(`${a.path}/profiles?email=dee@shop.example`)).body.profile;
  const ids = vendor.requests
    .slice(sent)
    .flatMap((r) => r.body.batch ?? [r.body])
    .map((e: any) => e.distinct_id);
  expect(ids).toEqual([profile.id, profile.id]);

  // Someone who was on the site before is the same person there as they were then, and with no IP
  // address of theirs isn't put where this server is.
  const site = await seedSource(h.t.db, "server", [], a.ws, "site");
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${site.writeKey}:${site.secret}`)}` },
    body: JSON.stringify({
      batch: [
        {
          type: "identify",
          messageId: "fay-1",
          anonymousId: "a-fay",
          traits: { email: "fay@shop.example" },
          context: { consent: { purposes: ["necessary", "analytics"] } },
        },
      ],
    }),
  });
  await route();
  const before = vendor.requests.length;
  await a.signed({ event_id: "2", form_response: { answers: { email: "fay@shop.example" } } });
  await route();
  const [form] = vendor.requests.slice(before).flatMap((r) => r.body.batch ?? [r.body]);
  expect(form).toMatchObject({ event: "Form Submitted", distinct_id: "a-fay", properties: { $geoip_disable: true } });
});

test("B59 a webhook field grants or denies its purpose on the profile, under the source's name, and gates what the profile's events reach", async () => {
  const s = await forms(undefined, "forms", {
    consent: { marketing: "form_response.answers.ads_ok" },
    timestamp: "form_response.submitted_at",
  });
  const hook = { module: "webhook", settings: { url: vendor.url }, purposes: ["marketing"] };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations: { ads: hook } } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const at = (minutes: number) => new Date(clock.getTime() - minutes * 60_000).toISOString();
  const latest = async () => {
    const [e] = (await s.mia.get(`${s.path}/events?name=${encodeURIComponent("Form Submitted")}`)).body.events;
    return (await s.mia.get(`${s.path}/events/${e.eventId}`)).body.deliveries[0].status;
  };

  await s.signed({
    event_id: "c1",
    form_response: { submitted_at: at(10), answers: { email: "eli@shop.example", ads_ok: true } },
  });
  await route();
  let p = (await s.mia.get(`${s.path}/profiles?email=eli@shop.example`)).body.profile;
  expect(p.consent).toEqual({ marketing: expect.objectContaining({ granted: true, source: "forms", at: at(10) }) });
  expect(await latest()).not.toBe("skipped");

  // An older submission arriving late never outdates the newer choice.
  await s.signed({
    event_id: "c0",
    form_response: { submitted_at: at(60), answers: { email: "eli@shop.example", ads_ok: false } },
  });
  await s.signed({
    event_id: "c2",
    form_response: { submitted_at: at(5), answers: { email: "eli@shop.example", ads_ok: false } },
  });
  await route();
  p = (await s.mia.get(`${s.path}/profiles?email=eli@shop.example`)).body.profile;
  expect(p.consent.marketing).toMatchObject({ granted: false, at: at(5) });
  expect(Object.keys(p.consent)).toEqual(["marketing"]);
});

// A connected app of any kind: its source and a way to call its webhook address.
async function app(module: string, secrets: Record<string, string>, settings: object = {}) {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  const keyed = Object.keys(secrets).length > 0;
  if (keyed) expect((await mia.put(`${w.path}/connections/${module}`, { module, secrets })).status).toBe(200);
  const made = await mia.post(`${w.path}/sources`, {
    name: module,
    type: "connector",
    module,
    ...(keyed && { connection: module }),
    settings,
  });
  expect(made.status).toBe(201);
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  const send = (body: string, headers: Record<string, string>) =>
    ingest.request(`/v1/hooks/${made.body.source.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  const events = async (name: string) =>
    (await mia.get(`${w.path}/events?name=${encodeURIComponent(name)}`)).body.events as any[];
  const body = async (eventId: string) => (await mia.get(`${w.path}/events/${eventId}`)).body;
  return { ...w, mia, send, events, body };
}

test("B181 a Shopify orders/create webhook becomes one Order Completed with the order id as its dedupKey, one event with the storefront's own", async () => {
  const s = await app("shopify", { webhookSecret: "shpss_key" });
  const hook = { module: "webhook", settings: { url: vendor.url } };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations: { hook } } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  // As Shopify sends it: ids past 2^53 as JSON numbers, money as decimal text.
  const order = `{"id":820982911946154508,"admin_graphql_api_id":"gid://shopify/Order/820982911946154508","email":"jon@example.com","created_at":"2026-12-20T10:00:00-05:00","currency":"USD","total_price":"404.95","phone":null,"customer":{"id":115310627314723954,"email":"jon@example.com","phone":null},"line_items":[{"id":866550311766439020,"product_id":632910392,"variant_id":null,"sku":"SKU2006-001","title":"IPod Nano","quantity":1,"price":"199.00"}]}`;
  const sign = (b: string, key = "shpss_key") => createHmac("sha256", key).update(b).digest("base64");
  expect(
    (await s.send(order, { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sign(order, "other") })).status,
  ).toBe(401);
  expect(
    (await s.send(order, { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sign(order) })).status,
  ).toBe(200);
  // A topic nobody mapped is answered, so Shopify does not retry it.
  await expect(
    (await s.send(order, { "x-shopify-topic": "orders/cancelled", "x-shopify-hmac-sha256": sign(order) })).json(),
  ).resolves.toMatchObject({ ignored: expect.any(String) });
  // The storefront's server sends the same order with the order id as its dedupKey (B22).
  const web = await seedSource(h.t.db, "server", [], s.ws, "store");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const storefront = {
    type: "track",
    event: "Order Completed",
    userId: "u-jon",
    messageId: deriveEventId(s.ws, "Order Completed", "820982911946154508"),
    properties: { order_id: "820982911946154508", total: 404.95 },
  };
  expect(
    (
      await ingest.request("/v1/batch", {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${web.writeKey}:${web.secret}`)}` },
        body: JSON.stringify({ batch: [storefront] }),
      })
    ).status,
  ).toBe(200);
  await route();

  const listed = await s.events("Order Completed");
  expect(new Set(listed.map((e) => e.eventId))).toEqual(new Set([storefront.messageId]));
  const detail = await s.body(storefront.messageId);
  expect(detail.deliveries.filter((d: any) => d.destination === "hook" && d.status !== "skipped")).toHaveLength(1);
  const fromShopify = detail.copies.find((c: any) => c.body.context?.externalIds);
  expect(fromShopify.body).toMatchObject({
    timestamp: "2026-12-20T15:00:00.000Z",
    properties: {
      order_id: "820982911946154508",
      total: 404.95,
      currency: "USD",
      products: [{ product_id: "632910392", sku: "SKU2006-001", quantity: 1, price: 199 }],
    },
    context: {
      traits: { email: "jon@example.com" },
      externalIds: [{ type: "shopify_customer_id", id: "115310627314723954" }],
    },
  });
  // The store knew the user and Shopify the email, and it is one order (B375).
  expect(
    (await s.mia.get(`${s.path}/profiles?shopify_customer_id=115310627314723954`)).body.profile.identifiers
      .map((i: any) => i.type)
      .sort(),
  ).toEqual(["email", "shopify_customer_id", "user_id"]);
});

test("B182 a Stripe invoice.paid or checkout.session.completed becomes the mapped event in the currency's own units, with the Stripe customer as an identifier", async () => {
  const s = await app("stripe", { signingSecret: "whsec_test" });
  const now = () => Math.floor(clock.getTime() / 1000);
  const signed = (event: object, t = now()) => {
    const b = JSON.stringify(event);
    return s.send(b, {
      "stripe-signature": `t=${t},v1=${"0".repeat(64)},v1=${createHmac("sha256", "whsec_test").update(`${t}.${b}`).digest("hex")}`,
    });
  };
  const evt = (type: string, object: object) => ({ id: `evt_${type}`, type, created: now(), data: { object } });

  // A one-time payment with an invoice, and that invoice's own invoice.paid: one order.
  const session = {
    id: "cs_1",
    object: "checkout.session",
    mode: "payment",
    payment_status: "paid",
    invoice: "in_1",
    amount_total: 129900,
    currency: "usd",
    customer: "cus_1",
    customer_details: { email: "kim@shop.example", phone: null },
  };
  expect((await signed(evt("checkout.session.completed", session))).status).toBe(200);
  expect(
    (
      await signed(
        evt("invoice.paid", {
          id: "in_1",
          amount_paid: 129900,
          currency: "usd",
          customer: "cus_1",
          customer_email: "kim@shop.example",
        }),
      )
    ).status,
  ).toBe(200);
  // A subscription's checkout is left to its invoice.paid, which counts in yen as yen.
  const sub = await signed(
    evt("checkout.session.completed", { ...session, id: "cs_2", mode: "subscription", invoice: "in_2" }),
  );
  expect(await sub.json()).toMatchObject({ ignored: expect.any(String) });
  expect(
    (await signed(evt("invoice.paid", { id: "in_2", amount_paid: 5000, currency: "jpy", customer: "cus_1" }))).status,
  ).toBe(200);
  // A signature from more than five minutes ago is refused.
  expect((await signed(evt("invoice.paid", { id: "in_3", amount_paid: 1, currency: "usd" }), now() - 600)).status).toBe(
    401,
  );
  await route();

  const orders = await s.events("Order Completed");
  const totals = await Promise.all(orders.map(async (e) => (await s.body(e.eventId)).copies[0].body.properties));
  expect(totals.sort((a, b) => a.order_id.localeCompare(b.order_id))).toEqual([
    { order_id: "in_1", total: 1299, currency: "USD" },
    { order_id: "in_2", total: 5000, currency: "JPY" },
  ]);
  const p = (await s.mia.get(`${s.path}/profiles?stripe_customer_id=cus_1`)).body.profile;
  expect(p.identifiers.map((i: any) => i.type).sort()).toEqual(["email", "stripe_customer_id"]);
});

test("B269 a refund from Shopify, Stripe or WooCommerce is its own event, about whoever the order was, with only what was paid back", async () => {
  const taken = async (s: Awaited<ReturnType<typeof app>>) => {
    const list = await s.events("Order Refunded");
    return Promise.all(list.map(async (e) => (await s.body(e.eventId)).copies[0].body));
  };
  const sales = async (s: Awaited<ReturnType<typeof app>>) =>
    (await s.mia.get(`${s.path}/performance?days=90`)).body.totals.sales;
  const today = new Date(clock.getTime() - 3_600_000).toISOString();

  // Shopify's refund has the order's id and nobody's name. Restocking with no money back is none.
  const shopify = await app("shopify", { webhookSecret: "shpss_key" });
  const push = (topic: string, body: string) =>
    shopify.send(body, {
      "x-shopify-topic": topic,
      "x-shopify-hmac-sha256": createHmac("sha256", "shpss_key").update(body).digest("base64"),
    });
  await push(
    "orders/create",
    `{"id":820982911946154508,"email":"jon@example.com","created_at":"${today}","currency":"USD","total_price":"404.95","line_items":[]}`,
  );
  await route();
  const refund = (id: number, transactions: string) =>
    `{"id":${id},"order_id":820982911946154508,"created_at":"${today}","note":"wrong size","user_id":799407056,"transactions":[${transactions}]}`;
  await push(
    "refunds/create",
    refund(
      1,
      `{"kind":"refund","status":"success","amount":"100.00","currency":"USD"},{"kind":"refund","status":"failure","amount":"100.00","currency":"USD"}`,
    ),
  );
  await push("refunds/create", refund(1, `{"kind":"refund","status":"success","amount":"100.00","currency":"USD"}`));
  await expect((await push("refunds/create", refund(2, ""))).json()).resolves.toMatchObject({
    ignored: "nothing was paid back",
  });
  await route();
  expect(await taken(shopify)).toEqual([
    expect.objectContaining({
      properties: { order_id: "820982911946154508", refund_id: "1", total: 100, currency: "USD" },
      context: expect.objectContaining({ traits: { email: "jon@example.com" } }),
    }),
  ]);
  expect(await sales(shopify)).toBeCloseTo(304.95, 6);
  // One paid on delivery, cancelled before any money was taken. A paid one waits for its refund.
  const cod = (status: string, more = "") =>
    `{"id":77,"email":"mo@example.com","created_at":"${today}","cancelled_at":"${today}","currency":"USD","total_price":"50.00","financial_status":"${status}","line_items":[]${more}}`;
  await push("orders/create", cod("pending"));
  await expect((await push("orders/create", cod("paid", `,"test":true`))).json()).resolves.toMatchObject({
    ignored: "a test order",
  });
  await route();
  expect(await sales(shopify)).toBeCloseTo(354.95, 6);
  await expect((await push("orders/cancelled", cod("refunded"))).json()).resolves.toMatchObject({
    ignored: expect.any(String),
  });
  await push("orders/cancelled", cod("pending"));
  await route();
  expect(await sales(shopify)).toBeCloseTo(304.95, 6);

  // Stripe's names only the payment.
  const stripe = await app("stripe", { signingSecret: "whsec_test" });
  const now = Math.floor(clock.getTime() / 1000);
  const signed = (type: string, object: object) => {
    const body = JSON.stringify({ id: `evt_${type}`, type, created: now, data: { object } });
    return stripe.send(body, {
      "stripe-signature": `t=${now},v1=${createHmac("sha256", "whsec_test").update(`${now}.${body}`).digest("hex")}`,
    });
  };
  await signed("checkout.session.completed", {
    id: "cs_9",
    mode: "payment",
    payment_status: "paid",
    payment_intent: "pi_9",
    amount_total: 5000,
    currency: "usd",
    customer: "cus_9",
    customer_details: { email: "kim@shop.example" },
  });
  await route();
  await signed("refund.created", {
    id: "re_1",
    amount: 1250,
    currency: "usd",
    payment_intent: "pi_9",
    charge: "ch_9",
    status: "succeeded",
  });
  await expect(
    (
      await signed("refund.created", {
        id: "re_2",
        amount: 100,
        currency: "usd",
        payment_intent: "pi_9",
        status: "failed",
      })
    ).json(),
  ).resolves.toMatchObject({ ignored: "the refund failed" });
  await route();
  expect(await taken(stripe)).toEqual([
    expect.objectContaining({
      properties: { order_id: "cs_9", refund_id: "re_1", payment_id: "pi_9", total: 12.5, currency: "USD" },
    }),
  ]);
  expect(await sales(stripe)).toBeCloseTo(37.5, 6);
  expect((await stripe.mia.get(`${stripe.path}/profiles?email=kim@shop.example`)).status).toBe(200);
  // An invoice doesn't say how it was paid, and Stripe says that apart.
  await signed("invoice.paid", {
    id: "in_9",
    amount_paid: 9000,
    currency: "usd",
    customer: "cus_9",
    billing_reason: "subscription_create",
  });
  await signed("invoice_payment.paid", {
    id: "inpay_9",
    invoice: "in_9",
    payment: { type: "payment_intent", payment_intent: "pi_10" },
  });
  await route();
  await signed("refund.created", {
    id: "re_3",
    amount: 9000,
    currency: "usd",
    payment_intent: "pi_10",
    status: "succeeded",
  });
  await route();
  expect((await taken(stripe)).map((e) => e.properties.order_id).sort()).toEqual(["cs_9", "in_9"]);
  expect(await sales(stripe)).toBeCloseTo(37.5, 6);

  // WooCommerce lists every refund on the order each time it changes, as a minus.
  const woo = await app("woocommerce", { webhookSecret: "wc-key" });
  const order = async (status: string, refunds: object[]) => {
    const body = JSON.stringify({
      id: 727,
      status,
      currency: "EUR",
      total: "30.00",
      date_created_gmt: today.slice(0, 19),
      date_paid_gmt: today.slice(0, 19),
      date_modified_gmt: today.slice(0, 19),
      billing: { email: "ida@shop.example" },
      line_items: [],
      refunds,
    });
    expect(
      (
        await woo.send(body, {
          "x-wc-webhook-topic": "order.updated",
          "x-wc-webhook-signature": createHmac("sha256", "wc-key").update(body).digest("base64"),
        })
      ).status,
    ).toBe(200);
  };
  await order("completed", []);
  await order("completed", [{ id: 801, reason: "", total: "-10.00" }]);
  await order("refunded", [
    { id: 802, reason: "all of it", total: "-20.00" },
    { id: 801, reason: "", total: "-10.00" },
  ]);
  await route();
  expect((await taken(woo)).map((e) => e.properties.total).sort()).toEqual([10, 20]);
  expect(await sales(woo)).toBeCloseTo(0, 6);
  // One nobody paid for never counted, so nothing comes off for it.
  const body = JSON.stringify({
    id: 728,
    status: "cancelled",
    payment_method: "bacs",
    currency: "EUR",
    total: "12.00",
    date_paid_gmt: null,
    billing: {},
    line_items: [],
    refunds: [],
  });
  const sent = await woo.send(body, {
    "x-wc-webhook-topic": "order.updated",
    "x-wc-webhook-signature": createHmac("sha256", "wc-key").update(body).digest("base64"),
  });
  expect(await sent.json()).toMatchObject({ ignored: expect.any(String) });
});

test("B373 an order from Shopify, Stripe or WooCommerce is of the visit that made it, by the visitor's id it carries or by how the shop says they came", async () => {
  const today = new Date(clock.getTime() - 3_600_000).toISOString();
  const id = "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d";
  const last = async (s: Awaited<ReturnType<typeof app>>, name = "Order Completed") =>
    (await s.body((await s.events(name))[0]!.eventId)).copies[0].body;
  const channels = async (s: Awaited<ReturnType<typeof app>>) =>
    (await s.mia.get(`${s.path}/performance?days=7`)).body.channels
      .filter((c: any) => c.orders)
      .map((c: any) => [c.channel, c.orders]);

  const shopify = await app("shopify", { webhookSecret: "shpss_key" });
  const push = (o: object) => {
    const body = JSON.stringify({ created_at: today, currency: "USD", total_price: "20.00", line_items: [], ...o });
    return shopify.send(body, {
      "x-shopify-topic": "orders/create",
      "x-shopify-shop-domain": "fern.myshopify.com",
      "x-shopify-hmac-sha256": createHmac("sha256", "shpss_key").update(body).digest("base64"),
    });
  };
  await push({
    id: 1,
    note_attributes: [
      { name: "gift", value: "yes" },
      { name: "__olanva", value: id },
    ],
    browser_ip: "203.0.113.9",
    client_details: { user_agent: "Mozilla/5.0" },
    landing_site: "/?utm_source=google",
  });
  await route();
  expect(await last(shopify)).toMatchObject({
    anonymousId: id,
    context: {
      ip: "203.0.113.9",
      userAgent: "Mozilla/5.0",
      page: { url: "https://fern.myshopify.com/?utm_source=google" },
    },
  });
  expect((await last(shopify)).context.arrived).toBeUndefined();
  // With no id, the page they first came to says which campaign it was. A sale at the till is one.
  await push({
    id: 2,
    email: "li@example.com",
    landing_site: "/products/fern?utm_source=facebook&utm_medium=paid_social&utm_campaign=Spring",
    referring_site: "https://www.facebook.com/",
  });
  await push({ id: 3, email: "mo@example.com", source_name: "pos", landing_site: "/" });
  await route();
  expect(await channels(shopify)).toEqual(expect.arrayContaining([["Paid social", 1]]));
  const till = (
    await Promise.all(
      (await shopify.events("Order Completed")).map(async (e) => (await shopify.body(e.eventId)).copies[0].body),
    )
  ).find((b) => b.properties.order_id === "3");
  expect(till.context).toMatchObject({ offline: "store" });
  expect(till.context.page).toBeUndefined();

  const stripe = await app("stripe", { signingSecret: "whsec_test" });
  const now = Math.floor(clock.getTime() / 1000);
  const signed = async (type: string, object: object) => {
    const body = JSON.stringify({ id: `evt_${type}`, type, created: now, data: { object } });
    return (
      await stripe.send(body, {
        "stripe-signature": `t=${now},v1=${createHmac("sha256", "whsec_test").update(`${now}.${body}`).digest("hex")}`,
      })
    ).json();
  };
  const session = { payment_status: "paid", amount_total: 5000, currency: "usd" };
  // The checkout of a subscription says who, and its invoice how much.
  await signed("checkout.session.completed", {
    ...session,
    id: "cs_1",
    mode: "subscription",
    customer: "cus_1",
    client_reference_id: id,
    customer_details: { email: "kim@shop.example" },
  });
  await signed("invoice.paid", { id: "in_1", amount_paid: 5000, currency: "usd", customer: "cus_1" });
  await route();
  const kim = (await stripe.mia.get(`${stripe.path}/profiles?anonymous_id=${id}`)).body.profile;
  expect(kim.identifiers.map((i: any) => i.type).sort()).toEqual(["anonymous_id", "email", "stripe_customer_id"]);
  // A shop's own reference is no visitor. A card saved and a free trial's invoice are no sale, and a bank payment is once it is through.
  expect(
    await signed("checkout.session.completed", { id: "cs_2", mode: "setup", payment_status: "no_payment_required" }),
  ).toMatchObject({ ignored: expect.any(String) });
  expect(
    await signed("invoice.paid", { id: "in_2", amount_paid: 0, currency: "usd", customer: "cus_2" }),
  ).toMatchObject({ ignored: expect.any(String) });
  expect(
    await signed("checkout.session.completed", { ...session, id: "cs_3", mode: "payment", payment_status: "unpaid" }),
  ).toMatchObject({ ignored: "not paid yet" });
  await signed("checkout.session.async_payment_succeeded", {
    ...session,
    id: "cs_3",
    mode: "payment",
    client_reference_id: "cart 42",
    customer_details: { email: "lu@shop.example" },
  });
  await route();
  const orders = await Promise.all(
    (await stripe.events("Order Completed")).map(async (e) => (await stripe.body(e.eventId)).copies[0].body),
  );
  expect(orders.map((o) => [o.properties.order_id, o.anonymousId]).sort()).toEqual([
    ["cs_3", undefined],
    ["in_1", undefined],
  ]);

  const woo = await app("woocommerce", { webhookSecret: "wc-key" });
  const body = JSON.stringify({
    id: 9,
    status: "processing",
    currency: "EUR",
    total: "30.00",
    date_created_gmt: today.slice(0, 19),
    billing: { email: "ida@shop.example", city: "Rome", country: "IT" },
    line_items: [],
    refunds: [],
    customer_ip_address: "203.0.113.7",
    customer_user_agent: "Mozilla/5.0",
    meta_data: [
      ["utm_source", "google"],
      ["utm_medium", "cpc"],
      ["utm_campaign", "Spring"],
      ["session_entry", "https://fern.example/"],
      ["referrer", "https://www.google.com/"],
    ].map(([k, value]) => ({ key: `_wc_order_attribution_${k}`, value })),
  });
  await woo.send(body, {
    "x-wc-webhook-topic": "order.created",
    "x-wc-webhook-signature": createHmac("sha256", "wc-key").update(body).digest("base64"),
  });
  await route();
  expect(await channels(woo)).toEqual([["Paid search", 1]]);
});

test("B374 a subscription's next payment counts as money and goes to no ad tool, and one of no amount is nothing", async () => {
  const s = await app("stripe", { signingSecret: "whsec_test" });
  await s.mia.put(`${s.path}/connections/meta`, { module: "meta", secrets: { accessToken: "EAAB".padEnd(30, "x") } });
  const destinations = {
    hook: { module: "webhook", settings: { url: vendor.url } },
    meta: { module: "meta", settings: { pixelId: "1234567890" }, connection: "meta", purposes: [] },
  };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const now = Math.floor(clock.getTime() / 1000);
  for (const [id, billing_reason] of [
    ["in_1", "subscription_create"],
    ["in_2", "subscription_cycle"],
  ]) {
    const body = JSON.stringify({
      type: "invoice.paid",
      created: now,
      data: {
        object: {
          id,
          billing_reason,
          amount_paid: 900,
          currency: "usd",
          customer: "cus_1",
          customer_email: "kim@shop.example",
        },
      },
    });
    await s.send(body, {
      "stripe-signature": `t=${now},v1=${createHmac("sha256", "whsec_test").update(`${now}.${body}`).digest("hex")}`,
    });
  }
  await route();
  expect((await s.mia.get(`${s.path}/performance?days=7`)).body.totals.sales).toBeCloseTo(18, 6);
  const went = Object.fromEntries(
    await Promise.all(
      (await s.events("Order Completed")).map(async (e) => {
        const b = await s.body(e.eventId);
        return [b.copies[0].body.properties.order_id, b.deliveries.map((d: any) => d.destination).sort()];
      }),
    ),
  );
  expect(went).toEqual({ in_1: ["hook", "meta"], in_2: ["hook"] });
});

// HubSpot at its HTTP boundary: search filtered, sorted and paged as the real one does it.
type Row = { id: string; properties: Record<string, string> };
function fakeHubspot() {
  const contacts: Row[] = [];
  const deals: Row[] = [];
  const links = new Map<string, string>();
  const fails = new Set<number>();
  // Contacts written through the upsert endpoint, by the portal the token reaches.
  const upserts: { portal: number; inputs: any[] }[] = [];
  const portals: Record<string, number> = { "Bearer pat-1": 111, "Bearer pat-2": 222 };
  // The time each search started from.
  const starts: number[] = [];
  let calls = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = JSON.parse(String(init?.body ?? "{}"));
    const portal = portals[(init!.headers as Record<string, string>)["authorization"] ?? ""];
    if (url.origin !== "https://api.hubapi.com" || !portal) return json({ message: "no" }, 401);
    if (fails.has(++calls)) return json({ message: "try again" }, 500);
    if (url.pathname === "/account-info/v3/details") return json({ portalId: portal });
    if (url.pathname === "/crm/v3/objects/contacts/batch/upsert") {
      upserts.push({ portal, inputs: body.inputs });
      return json({ status: "COMPLETE", results: [] });
    }
    const search = url.pathname.match(/^\/crm\/v3\/objects\/(contacts|deals)\/search$/);
    if (search) {
      const f = body.filterGroups[0].filters[0];
      if (!body.after) starts.push(Number(f.value));
      const t = (r: Row) => Date.parse(r.properties[f.propertyName]!);
      const sorted = (search[1] === "contacts" ? contacts : deals)
        .filter((r) => t(r) >= Number(f.value))
        .sort((a, b) => t(a) - t(b));
      const from = Number(body.after ?? 0);
      return json({
        results: sorted.slice(from, from + body.limit),
        ...(from + body.limit < sorted.length && { paging: { next: { after: String(from + body.limit) } } }),
      });
    }
    if (url.pathname === "/crm/v4/associations/deals/contacts/batch/read") {
      return json({
        results: body.inputs
          .filter((i: any) => links.has(i.id))
          .map((i: any) => ({ from: { id: i.id }, to: [{ toObjectId: Number(links.get(i.id)) }] })),
      });
    }
    return json({ message: "not found" }, 404);
  };
  return { contacts, deals, links, fails, starts, upserts, fetch, calls: () => calls };
}

async function hubspotSource(settings: object = {}) {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  expect(
    (await mia.put(`${w.path}/connections/hubspot`, { module: "hubspot", secrets: { accessToken: "pat-1" } })).status,
  ).toBe(200);
  const made = await mia.post(`${w.path}/sources`, {
    name: "crm",
    type: "connector",
    module: "hubspot",
    connection: "hubspot",
    settings,
  });
  expect(made.status).toBe(201);
  const ids = async () =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ event_id: string; n: number }>(
          sql`select event_id, count(*)::int as n from ingest_queue where source_id = ${made.body.source.id} group by event_id`,
        ),
      )
    ).rows;
  return { ...w, mia, id: made.body.source.id as string, ids };
}

test("B183 a HubSpot pull fetches only what changed since its cursor, and a restart resumes from it without gaps or repeats", async () => {
  clock = new Date();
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
  clock = new Date(clock.getTime() + 3 * 60_000);
  await pull();
  expect((await s.ids()).length).toBe(100);
  expect((await s.mia.get(`${s.path}/sources/${s.id}/health`)).body.lastError.message).toContain(
    "HubSpot answered 500",
  );

  clock = new Date(clock.getTime() + 6 * 60_000);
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
  clock = new Date(clock.getTime() + 6 * 60_000);
  await pull();
  expect((await s.ids()).length).toBe(150);
  hs.contacts[5]!.properties = { ...hs.contacts[5]!.properties, phone: "+14155550100", lastmodifieddate: at(200) };
  clock = new Date(clock.getTime() + 6 * 60_000);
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
  clock = new Date();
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
  clock = new Date(clock.getTime() + 4 * 60_000);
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
  clock = new Date();
  const s = await hubspotSource({ deals: false, consent: { marketing: "ads_opt_in" } });
  const hs = fakeHubspot();
  const t0 = clock.getTime();
  const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString();
  const pull = async (minutes: number) => {
    clock = new Date(t0 + minutes * 60_000);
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
  clock = new Date();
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
  clock = new Date(t0 + 3 * 60_000);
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

// A shop whose CRM has been connected for a year, its site's server sending what visitors did.
async function crmShop(
  destination: { name: string; module: string; settings: object; secrets: object; events?: object },
  settings: object = {},
) {
  clock = new Date();
  const s = await hubspotSource(settings);
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`update sources set created_at = created_at - interval '365 days' where id = ${s.id}`),
  );
  expect(
    (
      await s.mia.put(`${s.path}/connections/${destination.name}`, {
        module: destination.module,
        secrets: destination.secrets,
      })
    ).status,
  ).toBe(200);
  await s.mia.put(`${s.path}/draft`, {
    config: {
      v: 1,
      destinations: {
        [destination.name]: {
          module: destination.module,
          settings: destination.settings,
          connection: destination.name,
          purposes: ["necessary"],
          ...(destination.events && { events: destination.events }),
        },
      },
    },
  });
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const site = await seedSource(h.t.db, "server", [], s.ws, "site");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const visited = (batch: object[]) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${site.writeKey}:${site.secret}`)}` },
      body: JSON.stringify({ batch }),
    });
  const hs = fakeHubspot();
  const vendorFetch = via(vendor);
  const fetch: typeof globalThis.fetch = (input, init) =>
    String(input).startsWith("https://api.hubapi.com") ? hs.fetch(input, init) : vendorFetch(input, init);
  const pull = async () => {
    await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch });
    await route(fetch);
  };
  return { ...s, hs, visited, pull, fetch };
}
const daysAgo = (n: number) => new Date(clock.getTime() - n * 86_400_000);
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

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
  clock = new Date();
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
  clock = now;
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

// Salesforce at its HTTP boundary: a token for client credentials, and SOQL read for its object and
// time filter, two records a batch.
function fakeSalesforce() {
  const objects: Record<string, Record<string, any>[]> = { Lead: [], Contact: [], Opportunity: [] };
  const starts: string[] = [];
  const fails = new Set<number>();
  let queries = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const pages = new Map<string, { records: any[]; next?: string }>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/services/oauth2/token") {
      const ok =
        (init!.headers as Record<string, string>)["authorization"] === `Basic ${btoa("ck-1:cs-1")}` &&
        String(init?.body) === "grant_type=client_credentials";
      return ok
        ? json({
            access_token: "sf-tok",
            instance_url: "https://acme.my.salesforce.com",
            id: "https://login.salesforce.com/id/00Dacme/005mia",
          })
        : json({ error: "invalid_client", error_description: "invalid client credentials" }, 400);
    }
    if ((init!.headers as Record<string, string>)["authorization"] !== "Bearer sf-tok")
      return json([{ message: "Session expired", errorCode: "INVALID_SESSION_ID" }], 401);
    if (fails.has(++queries)) return json([{ message: "try again" }], 503);
    const more = url.pathname.match(/\/query\/(.+)$/);
    const page = more ? pages.get(more[1]!) : undefined;
    if (page)
      return json({
        done: !page.next,
        records: page.records,
        ...(page.next && { nextRecordsUrl: `/services/data/v62.0/query/${page.next}` }),
      });
    const soql = url.searchParams.get("q") ?? "";
    // A single-currency org, as most are.
    if (soql.includes("CurrencyIsoCode"))
      return json(
        [{ message: "No such column 'CurrencyIsoCode' on entity 'Opportunity'", errorCode: "INVALID_FIELD" }],
        400,
      );
    const [, object, since] = soql.match(/FROM (\w+) WHERE SystemModstamp >= (\S+) ORDER BY/)!;
    starts.push(`${object} ${since}`);
    const rows = objects[object!]!.filter(
      (r) => Date.parse(r["SystemModstamp"].replace(/\+0000$/, "Z")) >= Date.parse(since!),
    ).sort((a, b) => a["SystemModstamp"].localeCompare(b["SystemModstamp"]));
    const batches = Array.from({ length: Math.ceil(rows.length / 2) }, (_, i) => rows.slice(i * 2, i * 2 + 2));
    batches.forEach(
      (records, i) =>
        i > 0 &&
        pages.set(`${object}-${queries}-${i}`, {
          records,
          ...(batches[i + 1] && { next: `${object}-${queries}-${i + 1}` }),
        }),
    );
    return json({
      done: batches.length < 2,
      records: batches[0] ?? [],
      ...(batches[1] && { nextRecordsUrl: `/services/data/v62.0/query/${object}-${queries}-1` }),
    });
  };
  return { objects, starts, fails, fetch };
}

test("B184 Salesforce leads and contacts become identifies with their ids, and an opportunity stage reached after connecting becomes the mapped event on its primary contact", async () => {
  clock = new Date();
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
  clock = new Date(t0 + 4 * 60_000);
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: sf.fetch });
  clock = new Date(t0 + 10 * 60_000);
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
  clock = new Date(clock.getTime() + 48 * 3_600_000);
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
  clock = new Date();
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
    clock = new Date(clock.getTime() + 30 * 60_000);
    await pull();
    await checkAlerts(alerting);
  }
  expect(await messages()).toEqual([]);
  // Then the token stops working.
  for (let n = 1; n < 100; n++) hs.fails.add(hs.calls() + n);
  for (let i = 0; i < 3; i++) {
    clock = new Date(clock.getTime() + 30 * 60_000);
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

test("B220 a paid WooCommerce order becomes one Order Completed however many updates follow, a refund one Order Refunded, and the save ping is answered", async () => {
  clock = new Date();
  const s = await app("woocommerce", { webhookSecret: "wc&secret" });
  const hook = { module: "webhook", settings: { url: vendor.url } };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations: { hook } } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const sign = (b: string, key = "wc&secret") => createHmac("sha256", key).update(b).digest("base64");
  const order = (status: string) =>
    JSON.stringify({
      id: 727,
      status,
      currency: "EUR",
      total: "29.35",
      customer_id: 0,
      date_created_gmt: "2026-12-20T10:00:00",
      date_paid_gmt: status === "pending" ? null : "2026-12-20T10:01:00",
      date_modified_gmt: "2026-12-20T12:00:00",
      billing: { first_name: "Ida", last_name: "Berg", email: "ida@shop.example", phone: "" },
      line_items: [
        {
          id: 315,
          name: "Mug",
          product_id: 93,
          variation_id: 0,
          quantity: 2,
          sku: "MUG-1",
          price: 12.5,
          total: "25.00",
        },
      ],
    });
  const send = (topic: string, body: string, key?: string) =>
    s.send(body, { "x-wc-webhook-topic": topic, "x-wc-webhook-signature": sign(body, key) });

  // The unsigned ping when the webhook is saved, then an unpaid order.
  const ping = await s.send("webhook_id=42", {});
  expect(ping.status).toBe(200);
  await expect(ping.json()).resolves.toMatchObject({ ignored: expect.any(String) });
  await expect((await send("order.created", order("pending"))).json()).resolves.toMatchObject({
    ignored: expect.stringContaining("pending"),
  });
  expect((await send("order.updated", order("processing"), "other")).status).toBe(401);
  for (const status of ["processing", "processing", "completed"])
    expect((await send("order.updated", order(status))).status).toBe(200);
  expect((await send("order.updated", order("refunded"))).status).toBe(200);
  await route();

  const [paid, ...more] = await s.events("Order Completed");
  expect(more).toHaveLength(0);
  expect((await s.body(paid.eventId)).copies[0].body).toMatchObject({
    timestamp: "2026-12-20T10:01:00.000Z",
    properties: {
      order_id: "727",
      total: 29.35,
      currency: "EUR",
      products: [{ product_id: "93", sku: "MUG-1", name: "Mug", quantity: 2, price: 12.5 }],
    },
    context: { traits: { email: "ida@shop.example", firstName: "Ida", lastName: "Berg" } },
  });
  expect(await s.events("Order Refunded")).toHaveLength(1);
});

test("B221 a Pipedrive pull makes an identify per changed person and one Deal Won per deal won after connecting, on its person, fetched if unchanged", async () => {
  clock = new Date();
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
  clock = new Date(t0 + 4 * 60_000);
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
  clock = new Date(t0 + 12 * 60_000);
  await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch });
  expect(asked.slice(-3)).toEqual([`/api/v2/persons ${at(1)}`, `/api/v2/deals ${at(3)}`, "/api/v2/persons ids=8"]);
});

test("B224 a source shows when it last sent, and a website's check says whether each address loads, has the tag and forwards /_e/ here", async () => {
  clock = new Date();
  const { createServer } = await import("node:http");
  const { snippet } = await import("@olanva/recipes");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const site = { tagged: false, forwarded: false, key: "" };
  const server = createServer(async (req, res) => {
    if (req.url === "/")
      return res
        .writeHead(200, { "content-type": "text/html" })
        .end(`<html><head>${site.tagged ? snippet(site.key) : ""}</head></html>`);
    if (req.url!.startsWith("/_e/") && site.forwarded) {
      const r = await ingest.request(req.url!.slice(3));
      return res.writeHead(r.status, { "content-type": "text/javascript" }).end(await r.text());
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const w = await h.workspace({ mia: { role: "owner" }, vic: { role: "viewer" } });
    const mia = w.users.mia!;
    const made = await mia.post(`${w.path}/sources`, { name: "web", type: "browser", origins: [origin] });
    site.key = made.body.source.writeKey;
    const listed = async () => (await mia.get(`${w.path}/sources`)).body.sources.find((s: any) => s.name === "web");
    expect(await listed()).toMatchObject({ lastEventAt: null, lastDay: 0, everSent: false });

    const check = `${w.path}/sources/${made.body.source.id}/check`;
    expect((await w.users.vic!.post(check)).status).toBe(403);
    expect((await mia.post(check)).body.origins).toEqual([{ origin, loads: true, tag: false, forward: false }]);
    site.tagged = true;
    site.forwarded = true;
    expect((await mia.post(check)).body.origins).toEqual([{ origin, loads: true, tag: true, forward: true }]);

    const r = await ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin },
      body: JSON.stringify({
        writeKey: site.key,
        batch: [{ type: "page", messageId: crypto.randomUUID(), anonymousId: "a1" }],
      }),
    });
    expect(r.status).toBe(200);
    await route();
    expect(await listed()).toMatchObject({ lastEventAt: expect.any(String), lastDay: 1, everSent: true });
    // A week later the site is quiet, not unset.
    clock = new Date(clock.getTime() + 8 * 86_400_000);
    expect(await listed()).toMatchObject({ lastEventAt: null, lastDay: 0, everSent: true });
  } finally {
    server.close();
  }
});

test("B229 an owner names a subdomain of the site to collect on, the tag points there, and a host outside the site is refused", async () => {
  const w = await h.workspace({ mia: { role: "owner" }, max: { role: "marketer" } });
  const mia = w.users.mia!;
  const made = await mia.post(`${w.path}/sources`, {
    name: "shop",
    type: "browser",
    origins: ["https://www.shop.example"],
  });
  const id = made.body.source.id;
  const set = (who: typeof mia, collectHost: string | null) => who.patch(`${w.path}/sources/${id}`, { collectHost });

  expect((await set(w.users.max!, "collect.shop.example")).status).toBe(403);
  expect((await set(mia, "collect.elsewhere.example")).body.error.message).toBe(
    "collect.elsewhere.example is not under your site's address. Use a subdomain of it, such as collect.shop.example",
  );
  expect((await set(mia, "https://Collect.Shop.Example/")).body).toMatchObject({ collectHost: "collect.shop.example" });
  const listed = (await mia.get(`${w.path}/sources`)).body.sources.find((s: any) => s.id === id);
  expect(listed.tag).toContain(`src="https://collect.shop.example/v1/sdk.js?k=${made.body.source.writeKey}"`);

  // One host belongs to one source.
  const other = await h.workspace({ ana: { role: "owner" } });
  const theirs = await other.users.ana!.post(`${other.path}/sources`, {
    name: "shop",
    type: "browser",
    origins: ["https://shop.example"],
  });
  expect(
    (
      await other.users.ana!.patch(`${other.path}/sources/${theirs.body.source.id}`, {
        collectHost: "collect.shop.example",
      })
    ).status,
  ).toBe(409);

  expect((await set(mia, null)).body).toMatchObject({ collectHost: null });
  expect((await mia.get(`${w.path}/sources`)).body.sources.find((s: any) => s.id === id).tag).toContain(
    'src="/_e/v1/sdk.js',
  );
});

test("B375 a booking told of by the page and by the calendar app is one lead, about one person, whichever comes first", async () => {
  vendor.requests.length = 0;
  vendor.respond(
    {
      status: 200,
      body: {
        resource: {
          uri: "https://api.calendly.com/users/U1",
          current_organization: "https://api.calendly.com/organizations/O1",
        },
      },
    },
    { status: 201, body: { resource: { state: "active" } } },
  );
  const s = await app("calendly-people", { token: "cal-token" });
  // Calendly was told where to send by itself, with a key of ours to sign by.
  const asked = vendor.requests.at(-1)!;
  expect(asked.path).toBe("/webhook_subscriptions");
  expect(asked.body).toMatchObject({
    url: expect.stringMatching(/^https:\/\/collect\.test\/v1\/hooks\//),
    events: ["invitee.created"],
    scope: "user",
    user: "https://api.calendly.com/users/U1",
    organization: "https://api.calendly.com/organizations/O1",
  });
  const now = () => Math.floor(clock.getTime() / 1000);
  const booked = (uri: string, email: string, more: object = {}, key = asked.body.signing_key) => {
    const body = JSON.stringify({
      event: "invitee.created",
      payload: {
        uri,
        email,
        name: "Kim Lee",
        created_at: clock.toISOString(),
        scheduled_event: { name: "Intro" },
        tracking: {},
        ...more,
      },
    });
    return s.send(body, {
      "calendly-webhook-signature": `t=${now()},v1=${createHmac("sha256", key).update(`${now()}.${body}`).digest("hex")}`,
    });
  };
  const site = await seedSource(h.t.db, "server", [], s.ws, "site");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const onPage = (uri: string, anonymousId: string) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${site.writeKey}:${site.secret}`)}` },
      body: JSON.stringify({
        batch: [
          {
            type: "track",
            event: "Lead Created",
            dedupKey: uri,
            anonymousId,
            properties: { form: "acme/intro" },
            context: { consent: { purposes: ["necessary", "analytics"] } },
          },
        ],
      }),
    });
  const [a, b] = ["https://api.calendly.com/i/A", "https://api.calendly.com/i/B"];
  expect((await booked(a, "kim@shop.example", {}, "other")).status).toBe(401);
  await onPage(a, "v-a");
  await route();
  await booked(a, "kim@shop.example");
  await booked(b, "lu@shop.example");
  await route();
  await onPage(b, "v-b");
  expect(
    await (await booked("https://api.calendly.com/i/C", "kim@shop.example", { old_invitee: a })).json(),
  ).toMatchObject({ ignored: expect.any(String) });
  await route();
  expect(new Set((await s.events("Lead Created")).map((e) => e.eventId)).size).toBe(2);
  for (const [visitor, email] of [
    ["v-a", "kim@shop.example"],
    ["v-b", "lu@shop.example"],
  ]) {
    const { profile } = (await s.mia.get(`${s.path}/profiles?anonymous_id=${visitor}`)).body;
    expect(profile.identifiers.map((i: any) => i.value)).toContain(email);
  }

  // What the app refuses is shown, and nothing is left connected.
  vendor.respond({ status: 401, body: { message: "The access token is invalid" } });
  await s.mia.put(`${s.path}/connections/two`, { module: "calendly-people", secrets: { token: "bad" } });
  const refused = await s.mia.post(`${s.path}/sources`, {
    name: "two",
    type: "connector",
    module: "calendly-people",
    connection: "two",
  });
  expect([refused.status, refused.body.error.message]).toEqual([
    400,
    expect.stringContaining("doesn't accept this token"),
  ]);
  expect((await s.mia.get(`${s.path}/sources`)).body.sources.map((x: any) => x.name)).not.toContain("two");
});

test("B376 a lead from a form in an ad, a call or a form app is a lead of the ad or link that brought it, though the site never saw them", async () => {
  const [lead] = [
    async (s: Awaited<ReturnType<typeof app>>) =>
      await Promise.all((await s.events("Lead Created")).map(async (e) => (await s.body(e.eventId)).copies[0].body)),
  ];
  const at = new Date(clock.getTime() - 60_000).toISOString();

  const google = await app("google-lead-forms", { key: "a-long-key" }, { told: true });
  // Its campaign goes by its name once Google's costs are read.
  const other = await google.mia.post(`${google.path}/sources`, { name: "costs", type: "server" });
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values({
      workspaceId: google.ws,
      sourceId: other.body.source.id,
      day: at.slice(0, 10),
      campaignId: "77",
      campaign: "Dental spring",
      platform: "google",
      channel: "Paid search",
      spend: 5,
      currency: "USD",
    }),
  );
  const form = (more: object) =>
    google.send(
      JSON.stringify({
        lead_id: "L1",
        google_key: "a-long-key",
        gcl_id: "G-1",
        campaign_id: 77,
        form_id: 9,
        lead_submit_time: at,
        user_column_data: [
          { column_id: "FULL_NAME", string_value: "Ann Lee" },
          { column_id: "EMAIL", string_value: "ann@shop.example" },
          { column_id: "PHONE_NUMBER", string_value: "+60123456789" },
        ],
        ...more,
      }),
      {},
    );
  expect((await form({ google_key: "wrong" })).status).toBe(401);
  await expect((await form({ is_test: true })).json()).resolves.toMatchObject({ ignored: "a test lead" });
  await form({});
  await form({});
  await route();
  expect(await lead!(google)).toEqual([
    expect.objectContaining({
      properties: { form: "Google Ads", form_id: "9" },
      context: expect.objectContaining({
        traits: { email: "ann@shop.example", phone: "+60123456789", firstName: "Ann", lastName: "Lee" },
        clickIds: { gclid: "G-1" },
        campaign: { source: "google", medium: "cpc", id: "77", name: "Dental spring" },
      }),
    }),
  ]);
  expect((await google.mia.get(`${google.path}/profiles?email=ann@shop.example`)).body.profile.consent).toMatchObject({
    marketing: { granted: true },
  });
  expect(
    (await google.mia.get(`${google.path}/performance?days=7&view=leads`)).body.channels.find(
      (c: any) => c.channel === "Paid search",
    ),
  ).toBeTruthy();

  const rail = await app("callrail", { signingKey: "k" });
  const call = (o: object) => {
    const body = JSON.stringify({
      resource_id: "CAL1",
      direction: "inbound",
      first_call: true,
      customer_phone_number: "+17705551234",
      customer_name: "DENVER CO",
      start_time: at,
      duration: 90,
      answered: true,
      gclid: "G-2",
      landing_page_url: "https://pests.example/?gclid=G-2",
      source: "Google Ads",
      medium: "cpc",
      ...o,
    });
    return rail.send(body, { "signature-256": createHmac("sha256", "k").update(body).digest("base64") });
  };
  await call({});
  await expect((await call({ resource_id: "CAL2", first_call: false })).json()).resolves.toMatchObject({
    ignored: "someone who called before",
  });
  // Marked good later, it is the same call, a step further.
  await call({ lead_status: "good_lead", changes: ["lead_status"] });
  await route();
  expect(await lead!(rail)).toEqual([
    expect.objectContaining({
      properties: { form: "Phone call", duration: 90, answered: true },
      context: expect.objectContaining({ clickIds: { gclid: "G-2" }, arrived: true }),
    }),
  ]);
  expect(await rail.events("Lead Qualified")).toHaveLength(1);

  const typeform = await app("typeform-people", { signingSecret: "tf" });
  const answered = JSON.stringify({
    event_type: "form_response",
    form_response: {
      form_id: "abc",
      token: "T1",
      submitted_at: at,
      hidden: { utm_source: "newsletter", utm_medium: "email" },
      definition: { title: "Quote" },
      answers: [
        { type: "text", text: "secret" },
        { type: "email", email: "jo@shop.example" },
      ],
    },
  });
  expect(
    (
      await typeform.send(answered, {
        "typeform-signature": `sha256=${createHmac("sha256", "tf").update(answered).digest("base64")}`,
      })
    ).status,
  ).toBe(200);
  const cal = await app("calcom-people", { signingSecret: "cc" });
  const meeting = JSON.stringify({
    triggerEvent: "BOOKING_CREATED",
    createdAt: at,
    payload: {
      uid: "u1",
      type: "intro",
      title: "Intro between A and B",
      attendees: [{ email: "bo@shop.example", name: "Bo Tan" }],
    },
  });
  expect((await cal.send(meeting, { "x-cal-signature-256": "no-secret-provided" })).status).toBe(401);
  expect(
    (await cal.send(meeting, { "x-cal-signature-256": createHmac("sha256", "cc").update(meeting).digest("hex") }))
      .status,
  ).toBe(200);
  await route();
  const [t] = await lead!(typeform);
  expect(t).toMatchObject({
    properties: { form: "Quote", form_id: "abc" },
    context: { traits: { email: "jo@shop.example" }, campaign: { source: "newsletter", medium: "email" } },
  });
  expect(JSON.stringify(t)).not.toContain("secret");
  expect(await lead!(cal)).toEqual([
    expect.objectContaining({
      properties: { form: "intro" },
      context: expect.objectContaining({ traits: { email: "bo@shop.example", firstName: "Bo", lastName: "Tan" } }),
    }),
  ]);
});

test("B378 a webhook from any app is read by what its fields are called, once, and what isn't for it is left out", async () => {
  const at = new Date(clock.getTime() - 60_000).toISOString();
  const got = async (s: Awaited<ReturnType<typeof app>>, name: string) =>
    Promise.all((await s.events(name)).map(async (e) => (await s.body(e.eventId)).copies[0].body));

  const zap = await app("any-webhook", {});
  const lead = JSON.stringify({
    id: "row-1",
    created: at,
    "Full Name": "Ann Lee",
    "Work e-mail": "ann@shop.example",
    phone_number: "+1 415 555 0107",
    notes: "a private remark",
    page_url: "https://shop.example/quote?utm_source=facebook&utm_medium=paid_social&utm_campaign=Spring&fbclid=F1",
  });
  expect((await zap.send(lead, {})).status).toBe(200);
  await zap.send(lead, {});
  await expect((await zap.send(JSON.stringify({ hello: "world" }), {})).json()).resolves.toMatchObject({
    rejected: expect.stringContaining("nothing in it says who it was"),
  });
  await route();
  const [first, ...more] = await got(zap, "Lead Created");
  expect(more).toEqual([]);
  expect(first).toMatchObject({
    context: {
      traits: { email: "ann@shop.example", phone: "+1 415 555 0107", firstName: "Ann", lastName: "Lee" },
      clickIds: { fbclid: "F1" },
      campaign: { source: "facebook", medium: "paid_social", name: "Spring" },
      arrived: true,
    },
  });
  expect(JSON.stringify(first)).not.toContain("private");

  // A checkout that posts a form, counts in cents and sends its other news here too.
  const shop = await app(
    "any-webhook",
    {},
    { event: "Order Completed", cents: true, currency: "usd", when: "event=order.success" },
  );
  const form = (o: Record<string, string>) =>
    shop.send(new URLSearchParams(o).toString(), { "content-type": "application/x-www-form-urlencoded" });
  await expect((await form({ event: "order.pending", "customer[email]": "bo@shop.example" })).json()).resolves.toEqual({
    ok: true,
    ignored: "not what this source is for",
  });
  await form({
    event: "order.success",
    "data[order_id]": "O-7",
    "data[total]": "2599",
    "data[items][0][price]": "1300",
    "data[customer][id]": "c-1",
    "data[customer][email]": "bo@shop.example",
    "merchant[email]": "shop@shop.example",
  });
  await route();
  expect(await got(shop, "Order Completed")).toEqual([
    expect.objectContaining({
      properties: { order_id: "O-7", value: 25.99, currency: "USD" },
      context: expect.objectContaining({ traits: { email: "bo@shop.example" } }),
    }),
  ]);
});

test("B376 a lead from the form in a Facebook or Instagram ad is read from Meta once, with its campaign and lead id", async () => {
  clock = new Date();
  const w = await app("meta-lead-forms", { accessToken: "system-user" }, { pageId: "123456789", told: true });
  const at = (minutes: number) =>
    new Date(clock.getTime() + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "+0000");
  const leads = [
    {
      id: "900",
      created_time: at(1),
      ad_id: "5",
      campaign_id: "77",
      campaign_name: "Dental spring",
      platform: "ig",
      is_organic: false,
      field_data: [
        { name: "full_name", values: ["Ann Lee"] },
        { name: "email", values: ["ann@shop.example"] },
        { name: "what_hurts", values: ["a secret"] },
      ],
    },
    // From before connecting, and one with nobody in it.
    { id: "899", created_time: at(-90), field_data: [{ name: "email", values: ["old@shop.example"] }] },
    { id: "901", created_time: at(2), field_data: [{ name: "what_hurts", values: ["all"] }] },
  ];
  const asked: URL[] = [];
  const vendor = (async (input: string | URL) => {
    const u = new URL(String(input));
    asked.push(u);
    const token = u.searchParams.get("access_token");
    if (u.pathname === "/v27.0/123456789") {
      expect(token).toBe("system-user");
      return Response.json({ access_token: "page-token" });
    }
    // The forms and leads are the Page's to give.
    expect(token).toBe("page-token");
    if (u.pathname === "/v27.0/123456789/leadgen_forms")
      return Response.json({ data: [{ id: "44", name: "Free check" }] });
    expect(u.pathname).toBe("/v27.0/44/leads");
    return u.searchParams.get("after")
      ? Response.json({ data: leads.slice(1) })
      : Response.json({ data: leads.slice(0, 1), paging: { cursors: { after: "c1" }, next: "https://next" } });
  }) as unknown as typeof fetch;
  const read = async (minutes: number) => {
    clock = new Date(clock.getTime() + minutes * 60_000);
    await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: vendor });
    await route();
  };
  await read(4);
  await read(10);
  const events = await w.events("Lead Created");
  expect(events).toHaveLength(1);
  const { body, profileId } = (await w.body(events[0].eventId)).copies[0];
  expect(body).toMatchObject({
    properties: { form: "Free check" },
    context: {
      traits: { email: "ann@shop.example", firstName: "Ann", lastName: "Lee" },
      campaign: { source: "instagram", medium: "paid_social", name: "Dental spring", id: "77" },
      arrived: true,
    },
  });
  expect(JSON.stringify(body)).not.toContain("secret");
  const { profile } = (await w.mia.get(`${w.path}/profiles?email=ann@shop.example`)).body;
  expect(profile.id).toBe(profileId);
  expect(profile.identifiers.map((i: any) => `${i.type}:${i.value}`)).toContain("meta_lead_id:900");
  expect(profile.consent).toMatchObject({ marketing: { granted: true } });
  // The second read asks for what is newer than the newest it has.
  const since = asked
    .filter((u) => u.searchParams.has("filtering"))
    .map((u) => JSON.parse(u.searchParams.get("filtering")!)[0].value as number);
  expect(since.at(-1)!).toBeGreaterThan(since[0]!);
});

test("B379 a deal won in GoHighLevel after connecting is one sale, with the ad click it kept for the person", async () => {
  clock = new Date();
  const w = await app("gohighlevel", { token: "pit-1" }, { locationId: "ve9EPM428h8vShlRW1KT", currency: "usd" });
  const at = (minutes: number) => new Date(clock.getTime() + minutes * 60_000).toISOString();
  const deal = (id: string, won: number, more: object = {}) => ({
    id,
    name: "Roof",
    status: "won",
    monetaryValue: 4800,
    createdAt: at(-3 * 24 * 60),
    lastStatusChangeAt: at(won),
    contactId: "c1",
    contact: { id: "c1", name: "Ann Lee", email: "ann@shop.example" },
    sort: [1, id],
    ...more,
  });
  const deals = [deal("d1", 1), deal("d0", -90)];
  let busy = true;
  const vendor = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    expect(init?.headers).toMatchObject({ authorization: "Bearer pit-1", version: "v3" });
    // Too busy the first time, so the sale waits for the next read and keeps its click.
    if (u.pathname === "/contacts/c1" && busy) {
      busy = false;
      return Response.json({}, { status: 429 });
    }
    if (u.pathname === "/contacts/c1")
      return Response.json({ contact: { attributionSource: { gclid: "G-9", utmSource: "google" } } });
    expect(u.pathname).toBe("/opportunities/search");
    expect(u.searchParams.get("status")).toBe("won");
    return Response.json({ opportunities: deals });
  }) as unknown as typeof fetch;
  for (const minutes of [2, 10, 60]) {
    clock = new Date(clock.getTime() + minutes * 60_000);
    await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: vendor });
  }
  await route();
  const events = await w.events("Deal Won");
  expect(events).toHaveLength(1);
  expect((await w.body(events[0].eventId)).copies[0].body).toMatchObject({
    properties: { deal_id: "d1", order_id: "d1", value: 4800, currency: "USD" },
    context: { traits: { email: "ann@shop.example" }, clickIds: { gclid: "G-9" }, deal: { gohighlevel_id: "d1" } },
  });
});
