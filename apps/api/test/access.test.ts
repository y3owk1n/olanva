import { afterAll, beforeAll, expect, test } from "vitest";
import { harness, hookConfig } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => {
  await h.close();
});

test("B123 the API enforces roles, not just the console", async () => {
  const { path, users } = await h.workspace({
    vic: { role: "viewer" },
    mia: { role: "marketer" },
    pat: { role: "privacy" },
  });
  const { vic, mia, pat } = users as Required<typeof users>;
  const source = { name: "web", type: "browser", origins: ["https://shop.example"] };
  const member = { email: vic!.email, role: "owner" };

  expect((await vic!.put(`${path}/draft`, { config: hookConfig() })).status).toBe(403);
  expect((await pat!.put(`${path}/draft`, { config: hookConfig() })).status).toBe(403);
  expect((await vic!.get(`${path}/draft`)).status).toBe(200);
  for (const u of [vic, mia, pat]) {
    expect((await u!.post(`${path}/sources`, source)).status).toBe(403);
    expect((await u!.put(`${path}/members`, member)).status).toBe(403);
    expect((await u!.post("/api/v1/workspaces", { name: "Mine" })).status).toBe(403);
  }
  await mia!.put(`${path}/draft`, { config: hookConfig() });
  const hashes = Object.fromEntries((await mia!.get(`${path}/draft`)).body.changes.map((c: any) => [c.item, c.hash]));
  expect((await users.owner!.post(`${path}/approvals`, { items: hashes })).status).toBe(403);
  expect((await users.owner!.post(`${path}/sources`, source)).status).toBe(201);
});

test("B45 a manager sets a source's phone country, and a value that is not a country code is refused", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const made = await users.owner!.post(`${path}/sources`, { name: "api", type: "server", country: "us" });
  expect((await users.owner!.get(`${path}/sources`)).body.sources[0]).toMatchObject({ name: "api", country: "US" });
  const id = made.body.source.id;
  expect((await users.mia!.patch(`${path}/sources/${id}`, { country: "GB" })).status).toBe(403);
  const bad = await users.owner!.patch(`${path}/sources/${id}`, { country: "Britain" });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(bad.body)).toContain("country");
  expect((await users.owner!.patch(`${path}/sources/${id}`, { country: null })).status).toBe(200);
  expect((await users.owner!.get(`${path}/sources`)).body.sources[0].country).toBeNull();
});

test("B124 a saved vendor secret is never returned, only its last four characters", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const secret = "whsec_0123456789abcdefXYZW";
  const saved = await users.mia!.put(`${path}/connections/hook`, {
    module: "webhook",
    secrets: { signingSecret: secret },
  });
  expect(saved.body).toEqual({ name: "hook", module: "webhook", hints: { signingSecret: "XYZW" } });
  await users.mia!.put(`${path}/draft`, { config: hookConfig(undefined, { connection: "hook" }) });
  expect((await users.mia!.post(`${path}/publish`)).status).toBe(200);
  // A secret pasted into settings is refused, so it cannot come back through the draft.
  const pasted = await users.mia!.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: { hook: { module: "webhook", settings: { url: "https://h.example", signingSecret: secret } } },
    },
  });
  expect(pasted.status).toBe(422);
  // So is a credential in Headers, which every role can read.
  const header = await users.mia!.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: {
        hook: {
          module: "webhook",
          connection: "hook",
          settings: { url: "https://h.example", headers: { AUTHORIZATION: "Bearer tok_123" } },
        },
      },
    },
  });
  expect(header.status).toBe(422);
  expect(header.body.error.issues.map((i: { path: string }) => i.path)).toEqual(["destinations.hook.settings.headers"]);
  expect((await users.mia!.get(`${path}/draft`)).text).not.toContain("tok_123");

  for (const p of ["/connections", "/draft", "/versions", "/versions/1", "/audit"]) {
    const r = await users.mia!.get(`${path}${p}`);
    expect(r.status).toBe(200);
    expect(r.text).not.toContain(secret);
    expect(r.text).not.toContain(secret.slice(0, 10));
  }
});

test("B122 a new secret for a published destination waits in the draft like any other change", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  await users.mia!.put(`${path}/connections/hook`, {
    module: "webhook",
    secrets: { signingSecret: "whsec_first_0123456789", authorization: "Bearer old-token-AAAA" },
  });
  await users.mia!.put(`${path}/draft`, { config: hookConfig(undefined, { connection: "hook" }) });
  await users.mia!.post(`${path}/publish`);

  // Overwriting the connection would change what the published config sends, with no publish.
  const over = await users.mia!.put(`${path}/connections/hook`, {
    module: "webhook",
    secrets: { authorization: "Bearer new-token-BBBB" },
  });
  expect(over.status).toBe(409);
  expect((await users.mia!.del(`${path}/connections/hook`)).status).toBe(409);

  const copy = await users.mia!.put(`${path}/connections/hook-2`, {
    module: "webhook",
    secrets: { authorization: "Bearer new-token-BBBB" },
    copyFrom: "hook",
  });
  expect(copy.body.hints).toEqual({ signingSecret: "6789", authorization: "BBBB" });
  await users.mia!.put(`${path}/draft`, { config: hookConfig(undefined, { connection: "hook-2" }) });
  const draft = (await users.mia!.get(`${path}/draft`)).body;
  expect(draft.changes).toMatchObject([
    {
      item: "destinations.hook",
      change: "changed",
      before: { connection: "hook", secrets: { signingSecret: "ends in 6789", authorization: "ends in AAAA" } },
      after: { connection: "hook-2", secrets: { signingSecret: "ends in 6789", authorization: "ends in BBBB" } },
    },
  ]);
  // Even unpublished, a saved connection never changes, so an approval of hook-2 means these secrets.
  expect(
    (
      await users.mia!.put(`${path}/connections/hook-2`, {
        module: "webhook",
        secrets: { authorization: "Bearer other" },
      })
    ).status,
  ).toBe(409);
  expect((await users.mia!.del(`${path}/connections/hook-2`)).status).toBe(409);
});

test("B125 every edit, publish and rollback is in the audit log with actor and time", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  await users.mia!.put(`${path}/draft`, { config: hookConfig() });
  await users.mia!.post(`${path}/publish`);
  await users.mia!.put(`${path}/draft`, { config: hookConfig("https://hooks.example/v2") });
  await users.mia!.post(`${path}/publish`);
  await users.mia!.post(`${path}/rollback`, { version: 1, reason: "bad url" });
  const entries = (await users.mia!.get(`${path}/audit`)).body.entries;
  expect(entries.map((e: any) => [e.action, e.actor])).toEqual(
    expect.arrayContaining([
      ["draft.edit", users.mia!.email],
      ["publish", users.mia!.email],
      ["rollback", users.mia!.email],
    ]),
  );
  expect(entries.every((e: any) => Date.parse(e.at) > Date.now() - 60_000)).toBe(true);
});

test("B125 taking someone out of a workspace is logged with who it was, and only when they were in it", async () => {
  const { path, users } = await h.workspace({ mia: { role: "owner" }, lu: { role: "viewer" } });
  const { members } = (await users.mia!.get(`${path}/members`)).body;
  const lu = members.find((m: { email: string }) => m.email === users.lu!.email);
  for (let i = 0; i < 2; i++) expect((await users.mia!.del(`${path}/members/${lu.userId}`)).status).toBe(204);
  const { entries } = (await users.mia!.get(`${path}/audit`)).body;
  expect(entries.filter((e: any) => e.action === "member.remove").map((e: any) => e.target)).toEqual([users.lu!.email]);
});

test("B142 a user has a role per workspace and sees only their own workspaces", async () => {
  const a = await h.workspace({ sam: { role: "marketer" } });
  const b = await h.workspace();
  const other = await h.workspace();
  const sam = a.users.sam!;
  await b.users.owner!.put(`${b.path}/members`, { email: sam.email, role: "viewer" });

  const list = (await sam.get("/api/v1/workspaces")).body.workspaces;
  expect(list.map((w: any) => [w.id, w.role]).sort()).toEqual(
    [
      [a.ws, "marketer"],
      [b.ws, "viewer"],
    ].sort(),
  );
  expect((await sam.put(`${a.path}/draft`, { config: hookConfig() })).status).toBe(200);
  expect((await sam.put(`${b.path}/draft`, { config: hookConfig() })).status).toBe(403);
  expect((await sam.get(`${other.path}/draft`)).status).toBe(404);
});

test("an API key acts as its user in one workspace, and a cookie change needs the console's origin", async () => {
  const a = await h.workspace({ mia: { role: "marketer" } });
  const b = await h.workspace();
  const created = await a.users.mia!.post(`${a.path}/keys`, { name: "laptop" });
  expect(created.status).toBe(201);
  const key = h.client(a.users.mia!.email, { authorization: `Bearer ${created.body.key}` });
  expect((await key.put(`${a.path}/draft`, { config: hookConfig() })).status).toBe(200);
  expect((await key.post(`${a.path}/sources`, { name: "x", type: "server" })).status).toBe(403);
  expect((await key.get(`${b.path}/draft`)).status).toBe(404);
  expect((await h.client("x", { authorization: "Bearer fwk_nope" }).get("/api/v1/workspaces")).status).toBe(401);
  expect((await h.client("x", {}).get("/api/v1/workspaces")).status).toBe(401);

  const mia = a.users.mia!;
  const elsewhere = h.client(mia.email, { cookie: mia.headers["cookie"]!, origin: "https://evil.example" });
  expect((await elsewhere.get(`${a.path}/draft`)).status).toBe(200);
  expect((await elsewhere.put(`${a.path}/draft`, { config: hookConfig("https://evil.example/in") })).status).toBe(403);
});
