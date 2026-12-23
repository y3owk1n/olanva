import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { asSystem, deliveries } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { harness, hookConfig } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => {
  await h.close();
});

test("B122 a draft changes no routing until it is published, and B37 the event records its version", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  const ingest = createIngest(h.t.db);
  const versions = new VersionCache(h.t.db);
  const deps = { db: h.t.db, versions, catalogue, now: () => new Date() };
  const send = (id: string) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({
        writeKey: web.writeKey,
        batch: [{ type: "track", event: "Order Completed", messageId: id, anonymousId: "a1" }],
      }),
    });
  const routed = async () =>
    (await asSystem(h.t.db, (tx) => tx.select().from(deliveries).where(eq(deliveries.workspaceId, ws)))).map((d) => [
      d.eventId,
      d.configVersion,
    ]);

  expect((await users.mia!.put(`${path}/draft`, { config: hookConfig() })).status).toBe(200);
  await send("before-publish");
  await versions.refresh();
  await routeBatch(deps);
  expect(await routed()).toEqual([]);

  expect((await users.mia!.post(`${path}/publish`)).body.version).toBe(1);
  await send("after-publish");
  await versions.refresh();
  await routeBatch(deps);
  expect(await routed()).toEqual([["after-publish", 1]]);
});

test("B121 each publish is a version with author, time and diff, and rollback publishes an earlier one", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  await mia.put(`${path}/draft`, { config: hookConfig() });
  await mia.post(`${path}/publish`, { note: "first hook" });
  await mia.put(`${path}/draft`, { config: hookConfig("https://hooks.example/v2") });
  await mia.post(`${path}/publish`);

  const rb = await mia.post(`${path}/rollback`, { version: 1, reason: "v2 url is wrong" });
  expect(rb.status).toBe(200);
  const { versions } = (await mia.get(`${path}/versions`)).body;
  expect(versions.map((v: any) => [v.version, v.kind, v.author, v.changes, v.note])).toEqual([
    [3, "rollback", mia.email, [{ item: "destinations.hook", change: "changed" }], "v2 url is wrong"],
    [2, "publish", mia.email, [{ item: "destinations.hook", change: "changed" }], null],
    [1, "publish", mia.email, [{ item: "destinations.hook", change: "added" }], "first hook"],
  ]);
  expect(Date.parse(versions[0].publishedAt)).toBeGreaterThan(Date.now() - 60_000);
  expect((await mia.get(`${path}/versions/3`)).body.version.body.destinations.hook.settings.url).toBe(
    "https://hooks.example/in",
  );
});

test("B38 a draft that fails validation is refused with the fields named, and the published version stays", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  await mia.put(`${path}/draft`, { config: hookConfig() });
  await mia.post(`${path}/publish`);

  await mia.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: { hook: { module: "webhook", settings: { url: "not a url" } }, crm: { module: "nope" } },
    },
  });
  const r = await mia.post(`${path}/publish`);
  expect(r.status).toBe(422);
  expect(r.body.error.issues.map((i: any) => i.path).sort()).toEqual([
    "destinations.crm.module",
    "destinations.hook.settings.url",
  ]);
  expect((await mia.get(`${path}/versions`)).body.versions).toHaveLength(1);

  const bad = await mia.put(`${path}/draft`, {
    config: { v: 1, destinations: { hook: { module: "webhook", setings: {} } } },
  });
  expect(bad.status).toBe(422);
  expect(bad.body.error.issues[0].path).toBe("destinations.hook");

  // A destination may need only purposes the workspace lists.
  await mia.put(`${path}/draft`, { config: hookConfig(undefined, { purposes: ["advertising"] }) });
  const unlisted = await mia.post(`${path}/publish`);
  expect(unlisted.status).toBe(422);
  expect(unlisted.body.error.issues).toEqual([
    { path: "destinations.hook.purposes", message: expect.stringContaining("advertising") },
  ]);
});

test("B138 a mapping override takes only D21's fields, sources, transforms and conditions, and anything else is refused with the field named", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const withRule = (rule: unknown) => hookConfig(undefined, { events: { "Order Completed": rule } });
  const ok = await mia.put(`${path}/draft`, {
    config: withRule({
      as: "purchase",
      when: { path: "properties.total", op: "exists" },
      fields: [
        {
          to: "value",
          from: "properties.total_cents",
          transforms: [
            { op: "divide", by: 100 },
            { op: "round", digits: 2 },
          ],
        },
        {
          to: "items",
          from: "properties.products",
          transforms: [
            { op: "pick", field: "sku" },
            { op: "join", separator: "|" },
          ],
          when: { path: "properties.currency", op: "in", values: ["USD", "EUR"] },
        },
        { to: "source", value: "web" },
      ],
    }),
  });
  expect(ok.status).toBe(200);

  const refused = async (rule: unknown) => {
    const r = await mia.put(`${path}/draft`, { config: withRule(rule) });
    expect(r.status).toBe(422);
    return r.body.error.issues.map((i: any) => i.path);
  };
  const at = "destinations.hook.events.Order Completed";
  expect(
    await refused({ fields: [{ to: "value", from: "properties.total", transforms: [{ op: "eval", code: "x" }] }] }),
  ).toContain(`${at}.fields.0.transforms.0.op`);
  expect(await refused({ fields: [{ to: "value", from: "window.secret" }] })).toContain(`${at}.fields.0.from`);
  // A field that names an object's own machinery would change every object here.
  for (const to of ["__proto__.polluted", "a.constructor.prototype.x"])
    expect(await refused({ fields: [{ to, value: "yes" }] })).toContain(`${at}.fields.0.to`);
  expect(await refused({ fields: [{ to: "value", from: "properties.total", value: 1 }] })).toContain(
    `${at}.fields.0.from`,
  );
  expect(await refused({ when: { path: "properties.total", op: "matches", value: ".*" } })).toContain(`${at}.when.op`);
  expect(await refused({ fields: [{ to: "value", value: 1, script: "x" }] })).toContain(`${at}.fields.0`);
});

test("B150 with approvals on, publish waits for an approver other than the author", async () => {
  const { path, users } = await h.workspace({
    mia: { role: "marketer", approver: true },
    ana: { role: "marketer", approver: true },
  });
  await users.owner!.put(`${path}/settings`, { approvals: "all" });
  await users.mia!.put(`${path}/draft`, { config: hookConfig() });

  expect((await users.mia!.post(`${path}/publish`)).status).toBe(403);
  const draft = (await users.mia!.get(`${path}/draft`)).body;
  // The approver sees what the change does.
  expect(draft.changes[0]).toMatchObject({
    before: null,
    after: { module: "webhook", settings: { url: expect.any(String) } },
  });
  const items = Object.fromEntries(draft.changes.map((c: any) => [c.item, c.hash]));
  expect((await users.mia!.post(`${path}/approvals`, { items })).status).toBe(403);
  expect((await users.ana!.post(`${path}/approvals`, { items })).status).toBe(200);
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
});

test("B151 an edit after approval clears it, and an approval of stale content is refused", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" }, ana: { role: "marketer", approver: true } });
  await users.owner!.put(`${path}/settings`, { approvals: "all" });
  await users.mia!.put(`${path}/draft`, { config: hookConfig() });
  const seen = Object.fromEntries(
    (await users.ana!.get(`${path}/draft`)).body.changes.map((c: any) => [c.item, c.hash]),
  );
  await users.ana!.post(`${path}/approvals`, { items: seen });

  await users.mia!.put(`${path}/draft`, { config: hookConfig("https://hooks.example/other") });
  const draft = (await users.mia!.get(`${path}/draft`)).body;
  expect(draft.changes[0].approvedBy).toEqual([]);
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(403);
  expect((await users.ana!.post(`${path}/approvals`, { items: seen })).status).toBe(409);
});

test("B152 publish takes a chosen subset, and a draft on a stale base is refused until rebased", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" }, ana: { role: "marketer" } });
  const two = {
    v: 1,
    destinations: {
      a: { module: "webhook", settings: { url: "https://a.example/in" } },
      b: { module: "webhook", settings: { url: "https://b.example/in" } },
    },
  };
  await users.mia!.put(`${path}/draft`, { config: two });
  expect((await users.mia!.post(`${path}/publish`, { items: ["destinations.a"] })).status).toBe(200);
  const left = (await users.mia!.get(`${path}/draft`)).body;
  expect(left.changes.map((c: any) => c.item)).toEqual(["destinations.b"]);
  expect(Object.keys((await users.mia!.get(`${path}/versions/1`)).body.version.body.destinations)).toEqual(["a"]);

  // Someone rolls back underneath the draft.
  await users.ana!.put(`${path}/draft`, {
    config: {
      ...two,
      destinations: { ...two.destinations, a: { module: "webhook", settings: { url: "https://a2.example/in" } } },
    },
  });
  await users.ana!.post(`${path}/publish`, { items: ["destinations.a"] });
  await users.ana!.post(`${path}/rollback`, { version: 1, reason: "a2 broke" });
  const stale = await users.mia!.post(`${path}/publish`);
  expect(stale.status).toBe(409);
  expect(stale.body.error.message).toMatch(/Rebase/);
  const rebased = await users.mia!.post(`${path}/draft/rebase`);
  expect(rebased.body.draft.rebaseNeeded).toBe(false);
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
});

test("B223 one unpublished change or all of them are discarded, back to the published version, and a stale copy is refused", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" }, vic: { role: "viewer" } });
  const hook = (url: string) => ({ module: "webhook", settings: { url } });
  await users.mia!.put(`${path}/draft`, { config: { v: 1, destinations: { a: hook("https://a.example/in") } } });
  await users.mia!.post(`${path}/publish`);
  await users.mia!.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: { a: hook("https://a2.example/in"), b: hook("https://b.example/in") },
      plan: { "Lead Created": {} },
    },
  });
  const d = (await users.mia!.get(`${path}/draft`)).body;
  expect(d.changes.map((c: any) => c.item)).toEqual(["destinations.a", "destinations.b", "plan.Lead Created"]);

  expect((await users.vic!.post(`${path}/draft/discard`, { revision: d.revision })).status).toBe(403);
  const one = await users.mia!.post(`${path}/draft/discard`, { items: ["destinations.a"], revision: d.revision });
  expect(one.status).toBe(200);
  expect(one.body.changes.map((c: any) => c.item)).toEqual(["destinations.b", "plan.Lead Created"]);
  expect(one.body.config.destinations.a.settings.url).toBe("https://a.example/in");
  expect((await users.mia!.post(`${path}/draft/discard`, { revision: d.revision })).status).toBe(409);

  const all = await users.mia!.post(`${path}/draft/discard`, { revision: one.body.revision });
  expect(all.body.changes).toEqual([]);
  expect(all.body.config).toEqual((await users.mia!.get(`${path}/versions/1`)).body.version.body);
});

test("B153 rollback needs no approval and is audited with who and why", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" }, ana: { role: "marketer", approver: true } });
  await users.mia!.put(`${path}/draft`, { config: hookConfig() });
  await users.mia!.post(`${path}/publish`);
  await users.mia!.put(`${path}/draft`, { config: hookConfig("https://hooks.example/v2") });
  await users.mia!.post(`${path}/publish`);
  await users.owner!.put(`${path}/settings`, { approvals: "all" });

  const before = (await users.ana!.get(`${path}/draft`)).body;
  expect((await users.mia!.post(`${path}/rollback`, { version: 1, reason: "orders doubled" })).status).toBe(200);
  const [entry] = (await users.mia!.get(`${path}/audit`)).body.entries;
  expect(entry).toMatchObject({
    action: "rollback",
    actor: users.mia!.email,
    detail: { to: 1, reason: "orders doubled" },
  });
  // A save from a copy loaded before the rollback would silently undo it.
  const stale = await users.ana!.put(`${path}/draft`, {
    config: { ...before.config, plan: { "Lead Created": {} } },
    revision: before.revision,
  });
  expect(stale.status).toBe(409);
});

test("B153 a rollback to a version whose connection was deleted is refused, naming it", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  await users.mia!.put(`${path}/connections/hook-1`, { module: "webhook", secrets: { authorization: "Bearer one" } });
  await users.mia!.put(`${path}/draft`, { config: hookConfig(undefined, { connection: "hook-1" }) });
  await users.mia!.post(`${path}/publish`);
  await users.mia!.put(`${path}/connections/hook-2`, { module: "webhook", secrets: { authorization: "Bearer two" } });
  await users.mia!.put(`${path}/draft`, { config: hookConfig(undefined, { connection: "hook-2" }) });
  await users.mia!.post(`${path}/publish`);
  expect((await users.mia!.del(`${path}/connections/hook-1`)).status).toBe(204);
  // The name stays taken, so it can never come back with other secrets.
  expect(
    (
      await users.mia!.put(`${path}/connections/hook-1`, {
        module: "webhook",
        secrets: { authorization: "Bearer other" },
      })
    ).status,
  ).toBe(409);
  expect((await users.mia!.get(`${path}/connections`)).body.connections.map((c: { name: string }) => c.name)).toEqual([
    "hook-2",
  ]);

  const r = await users.mia!.post(`${path}/rollback`, { version: 1, reason: "back to one" });
  expect(r.status).toBe(409);
  expect(r.body.error.message).toContain("no connection named hook-1");
  expect((await users.mia!.get(`${path}/versions`)).body.versions).toHaveLength(2);
});

test("B154 with protected approvals only ad destinations, conversion events and consent wait", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  await users.owner!.put(`${path}/settings`, { approvals: "protected" });
  await users.mia!.put(`${path}/draft`, {
    config: {
      v: 1,
      plan: { "Order Completed": { conversion: true }, "Product Viewed": {} },
      destinations: hookConfig().destinations,
      consent: { adapter: { adapter: "api" } },
      identity: { purpose: "analytics" },
    },
  });
  const r = await users.mia!.post(`${path}/publish`);
  expect(r.status).toBe(403);
  expect(r.body.error.issues.map((i: any) => i.path).sort()).toEqual(["consent", "identity", "plan.Order Completed"]);
  expect(
    (await users.mia!.post(`${path}/publish`, { items: ["plan.Product Viewed", "destinations.hook"] })).status,
  ).toBe(200);
});

test("B152 a save from a stale copy of the shared draft is refused, so no change is lost", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" }, ana: { role: "marketer" } });
  const seen = (await users.mia!.get(`${path}/draft`)).body.revision;
  expect((await users.ana!.put(`${path}/draft`, { config: hookConfig(), revision: seen })).status).toBe(200);
  const stale = await users.mia!.put(`${path}/draft`, {
    config: { v: 1, plan: { "Lead Created": {} } },
    revision: seen,
  });
  expect(stale.status).toBe(409);
  expect((await users.mia!.get(`${path}/draft`)).body.changes.map((c: any) => c.item)).toEqual(["destinations.hook"]);
});

test("B150 an approver who changed an item cannot approve it, even after someone else edits it", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" }, ana: { role: "marketer", approver: true } });
  await users.owner!.put(`${path}/settings`, { approvals: "all" });
  await users.ana!.put(`${path}/draft`, { config: hookConfig() });
  await users.mia!.put(`${path}/draft`, { config: hookConfig("https://hooks.example/mia") });
  const draft = (await users.ana!.get(`${path}/draft`)).body;
  expect(draft.changes[0].editedBy).toEqual([users.ana!.email, users.mia!.email]);
  const items = Object.fromEntries(draft.changes.map((c: any) => [c.item, c.hash]));
  expect((await users.ana!.post(`${path}/approvals`, { items })).status).toBe(403);
});

test("B368 Google Analytics takes nothing but a purchase from the page and the server both", async () => {
  const { path, users } = await h.workspace({ mia: { role: "owner" } });
  const mia = users.mia!;
  expect(
    (await mia.put(`${path}/connections/ga`, { module: "ga4", secrets: { apiSecret: "secret-123456" } })).status,
  ).toBe(200);
  const events = {
    "Order Completed": { path: "both" },
    "Lead Created": { path: "both" },
    "Signed Up": { path: "browser" },
  };
  await mia.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: {
        ga: {
          module: "ga4",
          settings: { measurementId: "G-ABC123" },
          connection: "ga",
          purposes: ["analytics"],
          events,
        },
      },
    },
  });
  expect((await mia.post(`${path}/publish`)).body.error.issues).toEqual([
    { path: "destinations.ga.events.Lead Created.path", message: expect.stringContaining("would count this twice") },
  ]);
});
