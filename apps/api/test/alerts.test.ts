import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/catalogue";
import { asSystem } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, seedSource, type FakeVendor } from "@olanva/testkit";
import { checkAlerts, deliverDue, routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
let slack: FakeVendor;
beforeAll(async () => {
  h = await harness();
  vendor = await fakeVendor();
  slack = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await slack.close();
  await h.close();
});

test("B131 dead deliveries or an event's volume crossing a threshold raise an alert, posted once to Slack and email", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await mia.put(`${path}/draft`, {
    config: { v: 1, destinations: { hook: { module: "webhook", settings: { url: vendor.url } } } },
  });
  await mia.post(`${path}/publish`);
  // Slack must be https, so the fake vendor is reached through a fetch that rewrites the host.
  const slackUrl = "https://hooks.slack.test/services/T000/B000/XXXXXXXXsecret";
  const fetchVia: typeof fetch = (url, init) => fetch(String(url) === slackUrl ? slack.url : url, init);
  const mails: { to: string[]; subject: string; text: string }[] = [];
  const deps = {
    db: h.t.db,
    now: () => new Date(),
    secretKey: h.secretKey,
    fetch: fetchVia,
    mail: async (to: string[], subject: string, text: string) => void mails.push({ to, subject, text }),
  };

  const dead = await mia.post(`${path}/alert-rules`, {
    name: "Hook failing",
    kind: "dead",
    destination: "hook",
    window: "1h",
    threshold: 0,
    emails: ["ops@shop.example"],
    slackWebhook: slackUrl,
  });
  expect(dead.status).toBe(201);
  expect(dead.text).not.toContain("secret");
  await mia.post(`${path}/alert-rules`, {
    name: "No orders",
    kind: "volume",
    event: "Order Completed",
    window: "1h",
    threshold: 1,
    direction: "below",
  });

  await checkAlerts(deps);
  let listed = (await mia.get(`${path}/alerts`)).body;
  expect(listed.alerts.map((a: any) => a.message)).toEqual(["No Order Completed in the last hour"]);

  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const route = { db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey };
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [{ type: "track", event: "Order Completed", messageId: "o1", anonymousId: "a1" }],
    }),
  });
  await routeBatch(route);
  vendor.respond({ status: 400 });
  await deliverDue(route);

  await checkAlerts(deps);
  await checkAlerts(deps);
  listed = (await mia.get(`${path}/alerts`)).body;
  const of = (name: string) =>
    listed.alerts.find((a: any) => a.ruleId === listed.rules.find((r: any) => r.name === name).id);
  expect(of("No orders").closedAt).not.toBeNull();
  expect(of("Hook failing")).toMatchObject({ closedAt: null, value: 1, notified: { slack: "sent", email: "sent" } });
  expect(slack.requests.map((r) => r.body.text)).toEqual(["Olanva alert. 1 event didn't reach hook in the last hour."]);
  expect(mails).toEqual([
    {
      to: ["ops@shop.example"],
      subject: "Olanva alert: 1 event didn't reach hook in the last hour",
      text: expect.any(String),
    },
  ]);
  expect(JSON.stringify(listed)).not.toContain("XXXXXXXXsecret");
  expect(listed.rules.find((r: any) => r.name === "Hook failing").slackHint).toBe("cret");
});

test("B131 one alert can watch every tool, and an order the site and the server both send counts once", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  const till = await seedSource(h.t.db, "browser", ["https://till.example"], ws, "till");
  const destinations = Object.fromEntries(
    ["ads", "mail"].map((n) => [n, { module: "webhook", settings: { url: vendor.url } }]),
  );
  await mia.put(`${path}/draft`, { config: { v: 1, destinations } });
  await mia.post(`${path}/publish`);
  const add = async (rule: object) =>
    expect((await mia.post(`${path}/alert-rules`, { name: "x", ...rule })).status).toBe(201);
  await add({ kind: "dead", destination: "*", window: "24h", threshold: 0 });
  await add({ kind: "volume", event: "Order Completed", window: "7d", threshold: 2, direction: "below" });
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const route = { db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey };
  for (const [s, origin] of [
    [web, "https://shop.example"],
    [till, "https://till.example"],
  ] as const)
    await createIngest(h.t.db).request("/v1/batch", {
      method: "POST",
      headers: { origin },
      body: JSON.stringify({
        writeKey: s.writeKey,
        batch: [{ type: "track", event: "Order Completed", messageId: "o9", dedupKey: "o9", anonymousId: "a1" }],
      }),
    });
  await routeBatch(route);
  vendor.respond(...Array.from({ length: 4 }, () => ({ status: 400 })));
  while ((await deliverDue(route)) > 0);
  await checkAlerts({ db: h.t.db, now: () => new Date(), secretKey: h.secretKey });
  const messages = (await mia.get(`${path}/alerts`)).body.alerts.map((a: any) => a.message).sort();
  expect(messages).toEqual([
    expect.stringMatching(/^\d events? didn't reach ads, mail in the last day$/),
    "Only 1 Order Completed in the last 7 days, fewer than 2",
  ]);
});

test("B274 home is told what broke and what is missing, each once, and no more once it is put right", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "owner" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await mia.put(`${path}/draft`, {
    config: { v: 1, destinations: { hook: { module: "webhook", settings: { url: vendor.url } } } },
  });
  await mia.post(`${path}/publish`);
  const items = async () => (await mia.get(`${path}/attention`)).body.items;
  expect(await items()).toEqual([]);

  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const route = { db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey };
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [{ type: "track", event: "Order Completed", messageId: "a1", anonymousId: "a1" }],
    }),
  });
  await routeBatch(route);
  vendor.respond({ status: 400 });
  while ((await deliverDue(route)) > 0);
  expect(await items()).toEqual([{ kind: "failed", destination: "hook", title: "Webhook", events: 1 }]);
  // An alert that says it takes its place.
  await mia.post(`${path}/alert-rules`, { name: "x", kind: "dead", destination: "*", window: "1h", threshold: 0 });
  await checkAlerts({ db: h.t.db, now: () => new Date(), secretKey: h.secretKey });
  expect(await items()).toEqual([
    { kind: "alert", message: "1 event didn't reach hook in the last hour", at: expect.any(String) },
  ]);

  // An ad account that can't be read, and a file that stopped days ago. One that is over long ago says nothing.
  expect(
    (
      await mia.put(`${path}/connections/meta-ads`, {
        module: "meta-ads-spend",
        secrets: { accessToken: "t".repeat(30) },
      })
    ).status,
  ).toBe(200);
  const made = await mia.post(`${path}/sources`, {
    name: "meta-ads",
    type: "connector",
    module: "meta-ads-spend",
    connection: "meta-ads",
    settings: { accountId: "1234567" },
  });
  await asSystem(h.t.db, (tx) =>
    tx.execute(
      sql`insert into source_state (source_id, workspace_id, last_error) values (${made.body.source.id}, ${ws}, 'Meta no longer accepts this access token')`,
    ),
  );
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  for (const [platform, ago] of [
    ["microsoft", 6],
    ["pinterest", 50],
  ] as const)
    expect(
      (
        await mia.post(`${path}/spend`, {
          csv: `Campaign,Day,Cost\nA,${day(ago)},5\n`,
          spec: { platform, currency: "USD" },
        })
      ).status,
    ).toBe(200);
  expect((await items()).slice(1)).toEqual([
    {
      kind: "source",
      id: made.body.source.id,
      name: "meta-ads",
      title: "Meta Ads spend",
      costs: true,
      error: "Meta no longer accepts this access token",
    },
    { kind: "costs", platform: "microsoft", day: day(6) },
  ]);
  // Put right.
  await asSystem(h.t.db, (tx) => tx.execute(sql`update source_state set last_error = null where workspace_id = ${ws}`));
  expect(
    (
      await mia.post(`${path}/spend`, {
        csv: `Campaign,Day,Cost\nA,${day(1)},5\n`,
        spec: { platform: "microsoft", currency: "USD" },
      })
    ).status,
  ).toBe(200);
  expect((await items()).map((i: any) => i.kind)).toEqual(["alert"]);
});

test("B283 home warns before a connection's key ends by itself, for an ad account and a tool, and not once it is renewed", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "owner" } });
  const mia = users.mia!;
  const token = { accessToken: "t".repeat(30) };
  const connect = async (name: string, module: string) =>
    expect((await mia.put(`${path}/connections/${name}`, { module, secrets: token })).status).toBe(200);
  await connect("costs", "linkedin-ads-spend");
  await connect("ads", "linkedin");
  const made = await mia.post(`${path}/sources`, {
    name: "li",
    type: "connector",
    module: "linkedin-ads-spend",
    connection: "costs",
    settings: { accountId: "1234567" },
  });
  const destinations = (connection: string) => ({
    li: { module: "linkedin", connection, settings: { conversions: { "Order Completed": "104012" } } },
  });
  const publish = async (connection: string) => {
    const r = await mia.put(`${path}/draft`, { config: { v: 1, destinations: destinations(connection) } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await mia.post(`${path}/publish`)).status).toBe(200);
  };
  await publish("ads");
  const items = async () => (await mia.get(`${path}/attention`)).body.items;
  const aged = (days: number) =>
    asSystem(h.t.db, (tx) =>
      tx.execute(
        sql`update connections set updated_at = now() - make_interval(days => ${days}::int) where workspace_id = ${ws}`,
      ),
    );
  expect(await items()).toEqual([]);
  await aged(49);
  expect(await items()).toEqual([]);
  await aged(55);
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  expect(await items()).toEqual([
    { kind: "expiring", title: "LinkedIn Ads spend", source: made.body.source.id, day, days: 60 },
    { kind: "expiring", title: "LinkedIn", destination: "li", day, days: 60 },
  ]);
  await connect("ads-2", "linkedin");
  await publish("ads-2");
  expect((await items()).map((i: any) => i.source)).toEqual([made.body.source.id]);
});

test("B276 a website that moved is told of, its new address added, and strangers who took the key stay out of sight", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "owner" }, leo: { role: "marketer" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example.co.uk"], ws, "web");
  const send = async (origin: string) =>
    (
      await createIngest(h.t.db).request("/v1/batch", {
        method: "POST",
        headers: { origin },
        body: JSON.stringify({ writeKey: web.writeKey, batch: [{ type: "page", anonymousId: "a1" }] }),
      })
    ).status;
  const away = async () =>
    (await mia.get(`${path}/sources/${web.sourceId}/health`)).body.rejections.map((r: any) => r.reason);
  const home = async () => (await mia.get(`${path}/attention`)).body.items;
  expect(await send("https://www.example.co.uk")).toBe(403);
  expect(await send("https://other.co.uk")).toBe(403);
  expect(await send("null")).toBe(403);
  expect((await away()).sort()).toEqual(["site https://other.co.uk", "site https://www.example.co.uk"]);
  expect(await home()).toEqual([{ kind: "site", id: web.sourceId, name: "web", origin: "https://www.example.co.uk" }]);
  // A key anyone can read can't fill the page.
  for (let i = 0; i < 25; i++) await send(`https://x${i}.test`);
  expect(await away()).toHaveLength(20);

  const change = (who: typeof mia, origins: string[]) => who.patch(`${path}/sources/${web.sourceId}`, { origins });
  expect((await change(users.leo!, ["https://a.test"])).status).toBe(403);
  expect((await change(mia, [])).status).toBe(400);
  expect((await change(mia, ["javascript:alert(1)"])).status).toBe(400);
  expect(
    (await change(mia, ["https://shop.example.co.uk", "https://www.example.co.uk/shop?x=1"])).body.origins,
  ).toEqual(["https://shop.example.co.uk", "https://www.example.co.uk"]);
  expect(await send("https://www.example.co.uk")).toBe(200);
  expect(await home()).toEqual([]);
});

test("B131 an alert that can't be checked keeps no other from being raised", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const rule = { kind: "volume", event: "Order Completed", window: "1h", threshold: 1, direction: "below", emails: [] };
  const broken = await mia.post(`${path}/alert-rules`, { ...rule, name: "First" });
  expect(broken.status).toBe(201);
  expect((await mia.post(`${path}/alert-rules`, { ...rule, name: "Second" })).status).toBe(201);
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`update alert_rules set "window" = 'x' where workspace_id = ${ws} and name = 'First'`),
  );
  await checkAlerts({ db: h.t.db, now: () => new Date(), secretKey: h.secretKey });
  const open = await asSystem(h.t.db, (tx) =>
    tx.execute(sql`select r.name from alerts a join alert_rules r on r.id = a.rule_id where a.workspace_id = ${ws}`),
  );
  expect(open.rows).toEqual([{ name: "Second" }]);
});
