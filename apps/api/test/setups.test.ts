import { afterAll, beforeAll, expect, test } from "vitest";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(() => h.close());

const config = {
  v: 1,
  plan: {
    "Lead Submitted": {
      conversion: true,
      routeFrom: "web",
      wait: "10m",
      properties: { type: "object", properties: { service: { type: "string" } } },
    },
    "Quote Viewed": {},
  },
  destinations: {
    hook: {
      module: "webhook",
      connection: "hook",
      settings: { url: "https://hooks.clinic.example/in" },
      purposes: ["marketing"],
      events: {
        "Lead Submitted": {
          as: "lead",
          fields: [
            { to: "service", from: "properties.service" },
            { to: "token", value: "clinic-own-token" },
          ],
        },
      },
    },
  },
  consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "api" } },
  identity: { blocklist: ["frontdesk@clinic.example"], limits: { email: 3 } },
  rules: {
    quote: { event: "Quote Viewed", trigger: { on: "page", url: { path: { op: "prefix", value: "/quote" } } } },
  },
  rollups: { "Lead Submitted": ["service"] },
  audiences: {
    leads: { name: "Recent leads", rule: { event: "Lead Submitted", days: 30, where: { service: "whitening" } } },
    ana: { name: "Just Ana", rule: { trait: "email", op: "equals", value: "ana@clinic.example" } },
    both: { name: "Leads but Ana", rule: { all: [{ audience: "leads" }, { not: { audience: "ana" } }] } },
  },
};

test("B292 a new client starts from another's setup, as a draft, without its keys, accounts or people", async () => {
  const one = await h.workspace({ mia: { role: "marketer" }, vic: { role: "viewer" } });
  const admin = one.users.owner!;
  expect(
    (await admin.put(`${one.path}/connections/hook`, { module: "webhook", secrets: { signingSecret: "s-secret-1" } }))
      .status,
  ).toBeLessThan(300);
  await admin.post(`${one.path}/sources`, { name: "web", type: "browser", origins: ["https://clinic.example"] });
  expect((await admin.put(`${one.path}/draft`, { config })).status).toBe(200);
  const live = await admin.post(`${one.path}/publish`);
  expect(live.status, JSON.stringify(live.body)).toBe(200);
  expect(
    (
      await admin.post(`${one.path}/alert-rules`, {
        name: "Leads stopped",
        kind: "volume",
        event: "Lead Submitted",
        window: "1d",
        threshold: 1,
        direction: "below",
        emails: ["boss@clinic.example"],
      })
    ).status,
  ).toBe(201);

  const { setup, left } = (await one.users.vic!.get(`${one.path}/setup`)).body;
  // Nothing of the clinic's own is in it.
  expect(JSON.stringify(setup.config) + JSON.stringify(setup.alerts)).not.toMatch(/clinic|s-secret|token|@/);
  expect(setup.config.destinations.hook).toEqual({
    module: "webhook",
    settings: {},
    purposes: ["marketing"],
    enabled: true,
    events: { "Lead Submitted": { as: "lead", fields: [{ to: "service", from: "properties.service" }] } },
  });
  expect(setup.config.plan["Lead Submitted"]).toEqual({
    conversion: true,
    properties: { type: "object", properties: { service: { type: "string" } } },
  });
  expect(setup.config.identity).toMatchObject({ blocklist: [], limits: { email: 3 } });
  expect(left).toEqual([
    { item: "destinations.hook", why: "fixed" },
    { item: "audiences.ana", why: "person" },
    { item: "audiences.both", why: "person" },
  ]);

  // It lands in the new client's draft, and nothing is live.
  const made = await admin.post("/api/v1/workspaces", { name: "Second clinic", kind: "leads", currency: "MYR", setup });
  expect([made.status, made.body.left]).toEqual([201, []]);
  const path = `/api/v1/w/${made.body.workspace.id}`;
  const draft = (await admin.get(`${path}/draft`)).body;
  expect(draft.published).toBe(0);
  expect(Object.keys(draft.config.audiences)).toEqual(["leads"]);
  expect((await admin.get(`${path}/alerts`)).body.rules).toMatchObject([
    { name: "Leads stopped", emails: [], slackHint: null },
  ]);

  // B293: what still needs something is named, and the rest can go live.
  expect(draft.unfinished).toEqual({ "destinations.hook": { needs: [expect.any(String)] } });
  const ready = draft.changes.map((c: { item: string }) => c.item).filter((i: string) => !draft.unfinished[i]);
  const out = await admin.post(`${path}/publish`, { items: ready });
  expect(out.status, JSON.stringify(out.body)).toBe(200);
});

test("B292 a setup brought in keeps what is already there, takes only the parts asked for, and is refused when it isn't one", async () => {
  const w = await h.workspace({ mia: { role: "marketer" }, vic: { role: "viewer" } });
  const mia = w.users.mia!;
  expect(
    (await mia.put(`${w.path}/draft`, { config: { v: 1, plan: { "Lead Submitted": { onViolation: "block" } } } }))
      .status,
  ).toBe(200);
  // One made by hand, with everything a file must not bring.
  const file = {
    olanva: "setup",
    version: 1,
    name: "Clinic",
    kind: "leads",
    buyers: "people",
    config: { ...config, destinations: { ...config.destinations, gone: { module: "not-here" } } },
    alerts: [],
  };
  expect((await w.users.vic!.post(`${w.path}/setup`, { setup: file })).status).toBe(403);
  const some = await mia.post(`${w.path}/setup`, { setup: file, parts: ["tracking", "tools"] });
  expect(some.body.left).toEqual(
    expect.arrayContaining([
      { item: "plan.Lead Submitted", why: "here" },
      { item: "destinations.gone", why: "tool" },
    ]),
  );
  const draft = (await mia.get(`${w.path}/draft`)).body.config;
  expect(draft.plan["Lead Submitted"]).toEqual({ onViolation: "block" });
  expect(draft.destinations.hook).toMatchObject({ settings: {} });
  expect(draft.destinations.hook).not.toHaveProperty("connection");
  expect([draft.audiences, draft.rules, draft.consent]).toEqual([{}, {}, undefined]);

  const say = async (setup: unknown) => (await mia.post(`${w.path}/setup`, { setup })).body.error.message;
  expect(await say({ olanva: "tool" })).toBe("This isn't a setup file");
  expect(await say({ olanva: "setup", version: 2 })).toMatch(/made by a newer Olanva/);
  expect(await say({ ...file, config: { v: 1, extra: 1 } })).toMatch(/can't be used: config/);
  const bad = await w.users.owner!.post("/api/v1/workspaces", { name: "Never made", setup: { olanva: "tool" } });
  expect(bad.status).toBe(400);
  expect(
    (await w.users.owner!.get("/api/v1/workspaces")).body.workspaces.some(
      (x: { name: string }) => x.name === "Never made",
    ),
  ).toBe(false);
});
