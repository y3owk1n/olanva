import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
});
afterAll(async () => {
  await h.close();
});

const plan = { "Lead Created": { conversion: true }, "Product Viewed": {} };
const lead = {
  event: "Lead Created",
  trigger: { on: "submit", selector: "#lead", identify: { field: "email", kind: "email" } },
};
const viewed = {
  event: "Product Viewed",
  trigger: { on: "page", url: { path: { op: "prefix", value: "/p/" } } },
  properties: { name: { from: "text", selector: "h1" } },
};

test("B162 a codeless rule is a draft change that waits for approval when protected, and reaches the page only on publish", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  // The rules the page's script carries, by id.
  const onPage = async () => {
    const js = await (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
    return ["lead", "viewed"].filter((id) => js.includes(`\\"id\\":\\"${id}\\"`));
  };
  await users.owner!.put(`${path}/settings`, { approvals: "protected" });
  expect((await users.mia!.put(`${path}/draft`, { config: { v: 1, plan, rules: { lead, viewed } } })).status).toBe(200);
  expect((await users.mia!.get(`${path}/draft`)).body.changes.map((c: any) => c.item)).toEqual(
    expect.arrayContaining(["rules.lead", "rules.viewed"]),
  );
  expect(await onPage()).toEqual([]);

  // The lead rule emits a conversion event, so it waits like the event does.
  const r = await users.mia!.post(`${path}/publish`);
  expect(r.status).toBe(403);
  expect(r.body.error.issues.map((i: any) => i.path).sort()).toEqual(["plan.Lead Created", "rules.lead"]);
  expect((await users.mia!.post(`${path}/publish`, { items: ["plan.Product Viewed", "rules.viewed"] })).status).toBe(
    200,
  );
  expect(await onPage()).toEqual(["viewed"]);
});

test("a rule aimed at a form field or reading a value attribute is refused when the draft is saved, and one emitting an unplanned event on publish", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const put = (rule: object) => users.mia!.put(`${path}/draft`, { config: { v: 1, plan, rules: { r: rule } } });
  const cases: [object, string][] = [
    [
      { ...viewed, properties: { email: { from: "text", selector: "form input[type=email]" } } },
      "rules.r.properties.email.selector",
    ],
    [
      { ...viewed, properties: { note: { from: "text", selector: "textarea.note" } } },
      "rules.r.properties.note.selector",
    ],
    [
      { ...viewed, properties: { v: { from: "attribute", name: "VALUE", selector: ".plan" } } },
      "rules.r.properties.v.name",
    ],
    [{ event: "Lead Created", trigger: { on: "click", selector: "select.country" } }, "rules.r.trigger.selector"],
  ];
  for (const [rule, at] of cases) {
    const res = await put(rule);
    expect(res.status).toBe(422);
    expect(res.body.error.issues.map((i: any) => i.path)).toContain(at);
  }
  expect((await put({ ...viewed, properties: { plan: { from: "text", selector: ".select-plan" } } })).status).toBe(200);
  expect((await put({ ...viewed, event: "Coupon Applied" })).status).toBe(200);
  const r = await users.mia!.post(`${path}/publish`);
  expect(r.status).toBe(422);
  expect(r.body.error.issues.map((i: any) => i.path)).toContain("rules.r.event");
});

test("B164 health shows each rule's fires per day, and calls a rule silent once it fired 7 days running and then not for a day, until it fires again", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const api = await seedSource(h.t.db, "server", [], ws, "api");
  const off = { ...viewed, enabled: false };
  await users.mia!.put(`${path}/draft`, { config: { v: 1, plan, rules: { viewed, lead, off } } });
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
  const day = 86_400_000;
  const noon = Math.floor(Date.now() / day) * day + day / 2;
  const versions = new VersionCache(h.t.db);
  // Events as the page sends them, the rule's id in context, n of each on the day this many days ago.
  const fire = async (ago: number, counts: Record<string, number>) => {
    clock = new Date(noon - ago * day);
    const batch = Object.entries(counts).flatMap(([rule, n]) =>
      Array.from({ length: n }, () => ({
        type: "track",
        event: rule === "lead" ? "Lead Created" : "Product Viewed",
        messageId: crypto.randomUUID(),
        anonymousId: "a1",
        context: { rule },
      })),
    );
    await createIngest(h.t.db, { now: () => clock }).request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
      body: JSON.stringify({ batch }),
    });
    await versions.refresh();
    await routeBatch({ db: h.t.db, versions, catalogue, now: () => clock });
  };
  try {
    for (let ago = 9; ago >= 3; ago--) await fire(ago, { viewed: 1, lead: 2, off: 1 });
    await fire(2, { viewed: 1, lead: 2, off: 1 });
    await fire(1, { lead: 3 });
    clock = new Date(noon);
    const rules = async () =>
      Object.fromEntries((await users.mia!.get(`${path}/health`)).body.rules.map((r: any) => [r.id, r]));
    let by = await rules();
    expect(by.viewed.days.map((d: any) => d.count)).toEqual([1, 1, 1, 1, 1, 1, 1, 0, 0]);
    expect(by.viewed.days[8].day).toBe(new Date(noon).toISOString().slice(0, 10));
    expect(by.lead.days.map((d: any) => d.count)).toEqual([2, 2, 2, 2, 2, 2, 2, 3, 0]);
    expect([by.viewed.silent, by.lead.silent, by.off.silent]).toEqual([true, false, false]);

    // Still silent a day later, and no longer once it fires again.
    const later = noon + day;
    clock = new Date(later);
    by = await rules();
    expect(by.viewed.silent).toBe(true);
    await fire(-1, { viewed: 1 });
    by = await rules();
    expect(by.viewed.silent).toBe(false);
  } finally {
    clock = new Date();
  }
});
