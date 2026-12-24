import { afterAll, beforeAll, expect, test } from "vitest";
import { asSystem, groupMembers, members } from "@olanva/db";
import { eq, sql } from "drizzle-orm";
import { harness, type Client } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let root: Client;
beforeAll(async () => {
  h = await harness();
  root = await h.user("root", { admin: true });
});
afterAll(() => h.close());

const make = async (name: string) => (await root.post("/api/v1/groups", { name })).body.group.id as string;
const seen = async (c: Client) => (await c.get("/api/v1/workspaces")).body.workspaces.map((w: any) => [w.name, w.role]);
async function space(name: string) {
  const w = await h.workspace({ own: { role: "owner" } });
  await w.users.own!.put(`${w.path}/settings`, { name });
  // The admin who made it leaves, so one owner is left.
  const made = (await w.users.own!.get(`${w.path}/members`)).body.members.find(
    (m: any) => m.email === w.users.owner!.email,
  );
  expect((await w.users.own!.del(`${w.path}/members/${made.userId}`)).status).toBe(204);
  return { ...w, own: w.users.own! };
}

test("B306 a role on a group is a role in each of its workspaces, now and later, and its owner looks after its people", async () => {
  const [north, south, other] = [await space("North"), await space("South"), await space("Other")];
  const [lea, max, ivy] = [await h.user("lea"), await h.user("max"), await h.user("ivy")];
  const g = await make("Acme");
  const put = (c: Client, email: string, role: string, more: object = {}) =>
    c.put(`/api/v1/groups/${g}/people`, { email, role, ...more });
  expect((await root.put(`/api/v1/groups/${g}/workspaces/${north.ws}`)).status).toBe(204);
  expect((await put(root, lea.email, "owner")).status).toBe(200);
  expect(await seen(lea)).toEqual([["North", "owner"]]);
  // One added after is theirs too, and one outside never is.
  await root.put(`/api/v1/groups/${g}/workspaces/${south.ws}`);
  expect(await seen(lea)).toEqual([
    ["North", "owner"],
    ["South", "owner"],
  ]);
  expect((await lea.get(`${other.path}/draft`)).status).toBe(404);

  // Its owner adds people. Anyone else can't, nor can its owner change what is in it.
  expect((await put(lea, max.email, "marketer")).status).toBe(200);
  expect((await put(max, ivy.email, "viewer")).status).toBe(404);
  expect((await lea.put(`/api/v1/groups/${g}/workspaces/${other.ws}`)).status).toBe(403);
  expect((await lea.get("/api/v1/groups")).body.groups.map((x: any) => [x.name, x.people.length])).toEqual([
    ["Acme", 2],
  ]);
  expect((await max.get("/api/v1/groups")).body).toEqual({ groups: [], company: null });
  // Nor a key of its owner's, which is for one workspace.
  const key = (await lea.post(`${north.path}/keys`, { name: "ci" })).body.key;
  expect(
    (
      await h.app.request(`/api/v1/groups/${g}/people`, {
        method: "PUT",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ email: ivy.email, role: "owner" }),
      })
    ).status,
  ).toBe(404);

  // A role given in one workspace wins there, but nobody there can lower the group's owner.
  expect((await north.own.put(`${north.path}/members`, { email: max.email, role: "viewer" })).status).toBe(200);
  expect(await seen(max)).toEqual([
    ["North", "viewer"],
    ["South", "marketer"],
  ]);
  expect(
    (await north.own.put(`${north.path}/members`, { email: lea.email, role: "viewer" })).body.error.message,
  ).toMatch(/owner through Acme/);
  const list = (await south.own.get(`${south.path}/members`)).body.members;
  expect(list.map((m: any) => [m.email, m.role, m.group]).sort()).toEqual(
    [
      [lea.email, "owner", "Acme"],
      [max.email, "marketer", "Acme"],
      [south.own.email, "owner", null],
    ].sort(),
  );

  // Taken out of the group, it is out of their reach at once. The last owner can't be lost on the way.
  const own = list.find((m: any) => m.email === south.own.email).userId;
  expect((await lea.del(`${south.path}/members/${own}`)).status).toBe(204);
  expect((await root.del(`/api/v1/groups/${g}/workspaces/${south.ws}`)).body.error.message).toMatch(
    /at least one owner/,
  );
  expect((await root.del(`/api/v1/groups/${g}`)).body.error.message).toBe(
    "South would have no owner. Give it one first",
  );
  expect((await root.del(`/api/v1/groups/${g}/workspaces/${north.ws}`)).status).toBe(204);
  expect(await seen(lea)).toEqual([["South", "owner"]]);
  expect((await root.get("/api/v1/security-log")).body.entries.map((e: any) => e.action)).toEqual(
    expect.arrayContaining(["group.add", "group.workspace", "group.person", "group.no-workspace"]),
  );
});

test("B307 someone with the reports role sees the numbers, and nothing that says who anyone is", async () => {
  const w = await h.workspace({ own: { role: "owner" }, fin: { role: "reports" } });
  const fin = w.users.fin!;
  for (const p of ["performance?days=7", "journeys?days=7", "spend"])
    expect((await fin.get(`${w.path}/${p}`)).status, p).toBe(200);
  for (const p of [
    "profiles/recent",
    "profiles?email=a@b.example",
    "companies?days=7",
    "events",
    "events/x",
    "tail",
    "matching",
    "audiences",
    "draft",
    "members",
    "connections",
    "sources",
    "offline",
    "trait-names",
    "privacy/requests",
    "keys",
    "audit",
    "setup",
    "preview",
    "performance/x",
  ])
    expect((await fin.get(`${w.path}/${p}`)).status, p).toBe(403);
  expect((await fin.post(`${w.path}/keys`, { name: "k" })).status).toBe(403);
  expect((await fin.post(`${w.path}/spend`, {})).status).toBe(403);
});

test("B308 access given until a day ends by itself, and no workspace is left to an owner who will be gone", async () => {
  const w = await space("Short");
  const [tom, g] = [await h.user("tom"), await make("Short group")];
  await root.put(`/api/v1/groups/${g}/workspaces/${w.ws}`);
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  expect(
    (await w.own.put(`${w.path}/members`, { email: tom.email, role: "marketer", until: soon })).body,
  ).toMatchObject({ until: soon });
  expect(
    (await w.own.put(`${w.path}/members`, { email: tom.email, role: "marketer", until: "2020-01-01T00:00:00Z" }))
      .status,
  ).toBe(400);
  expect(await seen(tom)).toEqual([["Short", "marketer"]]);
  expect((await w.own.put(`${w.path}/members`, { email: w.own.email, role: "owner", until: soon })).status).toBe(409);
  await asSystem(h.t.db, (tx) =>
    tx
      .update(members)
      .set({ until: new Date(Date.now() - 1000) })
      .where(eq(members.role, "marketer")),
  );
  expect(await seen(tom)).toEqual([]);
  expect((await tom.get(`${w.path}/draft`)).status).toBe(404);
  // The same through a group.
  await root.put(`/api/v1/groups/${g}/people`, { email: tom.email, role: "viewer", until: soon });
  expect(await seen(tom)).toEqual([["Short", "viewer"]]);
  await asSystem(h.t.db, (tx) =>
    tx
      .update(groupMembers)
      .set({ until: new Date(Date.now() - 1000) })
      .where(eq(groupMembers.groupId, g)),
  );
  expect(await seen(tom)).toEqual([]);
});

test("B309 an admin downloads everyone and all they can open, and nobody else does", async () => {
  const w = await space("Ledger");
  const [una, g] = [await h.user("una"), await make("Books")];
  await root.put(`/api/v1/groups/${g}/workspaces/${w.ws}`);
  await root.put(`/api/v1/groups/${g}/people`, { email: una.email, role: "reports" });
  const sheet = (await root.get("/api/v1/accounts/access.csv")).text.split("\r\n");
  expect(sheet[0]).toBe("person,name,can sign in,admin,second step,last here,workspace,role,approver,through,ends");
  expect(sheet.find((l) => l.startsWith(una.email))).toMatch(/,yes,no,no,\d{4}-\d\d-\d\d,Ledger,reports,no,Books,$/);
  expect(sheet.find((l) => l.startsWith(w.own.email))).toMatch(/,Ledger,owner,no,their own,$/);
  expect((await una.get("/api/v1/accounts/access.csv")).status).toBe(403);
});

test("B306 two owners who take each other out at the same moment leave one of them", async () => {
  for (let i = 0; i < 8; i++) {
    const { ws, path, users } = await h.workspace({ ann: { role: "owner" } });
    const list = (await users["owner"]!.get(`${path}/members`)).body.members as { userId: string; email: string }[];
    const id = (email: string) => list.find((m) => m.email === email.toLowerCase())!.userId;
    const [a, b] = await Promise.all([
      users["owner"]!.del(`${path}/members/${id(users["ann"]!.email)}`),
      users["ann"]!.del(`${path}/members/${id(users["owner"]!.email)}`),
    ]);
    expect([a.status, b.status]).toContain(204);
    const left = await asSystem(h.t.db, (tx) =>
      tx.execute(sql`select 1 from members where workspace_id = ${ws} and role = 'owner'`),
    );
    expect(left.rows).toHaveLength(1);
  }
});
