import { createHmac } from "node:crypto";
import { adCosts, asSystem } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { seedSource, via } from "@olanva/testkit";
import { checkAlerts } from "@olanva/worker";
import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { clock, forms, h, route, setClock, useApp, vendor } from "./connected.js";

useApp();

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
  setClock(new Date(clock.getTime() + 7 * 3_600_000));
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
  setClock(new Date(clock.getTime() + 7 * 3_600_000));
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

test("B224 a source shows when it last sent, and a website's check says whether each address loads, has the tag and forwards /_e/ here", async () => {
  setClock(new Date());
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
    setClock(new Date(clock.getTime() + 8 * 86_400_000));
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
