import { afterAll, beforeAll, expect, test } from "vitest";
import { createIngest } from "@fluxwren/ingest";
import { seedSource } from "@fluxwren/testkit";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => {
  await h.close();
});

const plan = { "Lead Created": { conversion: true }, "Product Viewed": {} };
const lead = { event: "Lead Created", trigger: { on: "submit", selector: "#lead", identify: { field: "email", kind: "email" } } };
const viewed = { event: "Product Viewed", trigger: { on: "page", url: { path: { op: "prefix", value: "/p/" } } }, properties: { name: { from: "text", selector: "h1" } } };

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
  expect((await users.mia!.get(`${path}/draft`)).body.changes.map((c: any) => c.item)).toEqual(expect.arrayContaining(["rules.lead", "rules.viewed"]));
  expect(await onPage()).toEqual([]);

  // The lead rule emits a conversion event, so it waits like the event does.
  const r = await users.mia!.post(`${path}/publish`);
  expect(r.status).toBe(403);
  expect(r.body.error.issues.map((i: any) => i.path).sort()).toEqual(["plan.Lead Created", "rules.lead"]);
  expect((await users.mia!.post(`${path}/publish`, { items: ["plan.Product Viewed", "rules.viewed"] })).status).toBe(200);
  expect(await onPage()).toEqual(["viewed"]);
});

test("a rule aimed at a form field or reading a value attribute is refused when the draft is saved, and one emitting an unplanned event on publish", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const put = (rule: object) => users.mia!.put(`${path}/draft`, { config: { v: 1, plan, rules: { r: rule } } });
  const cases: [object, string][] = [
    [{ ...viewed, properties: { email: { from: "text", selector: "form input[type=email]" } } }, "rules.r.properties.email.selector"],
    [{ ...viewed, properties: { note: { from: "text", selector: "textarea.note" } } }, "rules.r.properties.note.selector"],
    [{ ...viewed, properties: { v: { from: "attribute", name: "VALUE", selector: ".plan" } } }, "rules.r.properties.v.name"],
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
