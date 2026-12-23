import { afterAll, beforeAll, expect, test } from "vitest";
import { harness, type Client } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let root: Client;
beforeAll(async () => {
  h = await harness();
  root = await h.user("root", { admin: true });
});
afterAll(() => h.close());

const hook = (purposes: string[], url = "https://hooks.example/in", adapter: object = { adapter: "api" }) => ({
  v: 1,
  consent: { purposes: ["analytics", "marketing"], adapter },
  destinations: { hook: { module: "webhook", settings: { url }, purposes, enabled: true } },
});

test("B312 a company's rules hold in every workspace, a group can only be stricter, and nobody there can ask for less", async () => {
  const w = await h.workspace({ ann: { role: "owner" }, bob: { role: "marketer", approver: true } });
  const free = await h.workspace({ cy: { role: "owner" } });
  const [ann, bob, cy] = [w.users.ann!, w.users.bob!, free.users.cy!];
  const g = (await root.post("/api/v1/groups", { name: "Acme" })).body.group.id;
  await root.put(`/api/v1/groups/${g}/workspaces/${w.ws}`);
  // Live from before, with no yes needed.
  await ann.put(`${w.path}/draft`, { config: hook([]) });
  expect((await ann.post(`${w.path}/publish`)).status).toBe(200);
  expect((await root.put(`/api/v1/groups/${g}/rules`, { approvals: "all", consent: true })).status).toBe(200);
  expect((await ann.put(`/api/v1/groups/${g}/rules`, { approvals: "off", consent: false })).status).toBe(403);
  const { behind } = (await root.get(`/api/v1/groups/${g}/rules`)).body;
  expect(behind).toEqual([expect.objectContaining({ id: w.ws, tools: ["Webhook"], approvers: 1 })]);

  // The workspace says nothing of its own, and still both hold.
  expect((await ann.put(`${w.path}/settings`, { approvals: "protected" })).body.error.message).toMatch(/every change/);
  await ann.put(`${w.path}/draft`, { config: hook([], "https://hooks.example/two") });
  expect((await ann.post(`${w.path}/publish`)).body.error.issues).toEqual([
    { path: "destinations.hook.purposes", message: expect.stringMatching(/visitor's yes/) },
  ]);
  // Nor may it say yes for everyone.
  await ann.put(`${w.path}/draft`, {
    config: hook(["analytics"], "https://hooks.example/two", { adapter: "none", granted: ["analytics"] }),
  });
  expect((await ann.post(`${w.path}/publish`)).body.error.issues).toEqual([
    { path: "consent.adapter", message: expect.stringMatching(/say yes themselves/) },
  ]);
  await ann.put(`${w.path}/draft`, { config: hook(["analytics"], "https://hooks.example/two") });
  expect((await ann.post(`${w.path}/publish`)).body.error.message).toMatch(/waiting for approval/);
  const view = (await bob.get(`${w.path}/draft`)).body;
  expect(view.approvals).toBe("all");
  await bob.post(`${w.path}/approvals`, { items: Object.fromEntries(view.changes.map((c: any) => [c.item, c.hash])) });
  expect((await ann.post(`${w.path}/publish`)).status).toBe(200);
  // Going back is no way round it.
  expect((await ann.post(`${w.path}/rollback`, { version: 1, reason: "try" })).body.error.message).toMatch(
    /visitor's yes/,
  );

  // Outside the group nothing changed, until it is asked of everyone.
  await cy.put(`${free.path}/draft`, { config: hook([]) });
  expect((await cy.post(`${free.path}/publish`)).status).toBe(200);
  expect((await root.put("/api/v1/rules", { approvals: "protected", consent: true })).status).toBe(200);
  const mine = (await cy.get("/api/v1/workspaces")).body.workspaces[0];
  expect(mine.rules).toEqual({ approvals: "protected", consent: true });
  await cy.put(`${free.path}/draft`, { config: hook([], "https://hooks.example/three") });
  expect((await cy.post(`${free.path}/publish`)).status).toBe(422);
  // The group's stricter one still counts where it is.
  expect((await ann.get("/api/v1/workspaces")).body.workspaces[0].rules).toEqual({ approvals: "all", consent: true });
  expect(
    (await root.get("/api/v1/security-log")).body.entries.filter((e: any) => e.action === "rules.set"),
  ).toHaveLength(2);
  await root.put("/api/v1/rules", { approvals: "off", consent: false });
});
