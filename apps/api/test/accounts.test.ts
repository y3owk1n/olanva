import { createHmac, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createAuth, firstCode, ssoFromEnv } from "@olanva/auth";
import { asSystem, instanceSettings } from "@olanva/db";
import { catalogue } from "@olanva/catalogue";
import { createApi, Tail } from "../src/index.js";
import { harness, ORIGIN, type Client } from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

let h: Awaited<ReturnType<typeof harness>>;
let root: Client;
let clock = Date.now();
beforeAll(async () => {
  h = await harness(() => new Date(clock));
  root = await h.user("root", { admin: true });
});
afterAll(() => h.close());

type App = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };
const post = (app: App, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const cookies = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .join("; ");
// Someone added by the admin, with the one-time password.
async function add(name: string) {
  const r = await root.post("/api/v1/users", { email: `${name}-${randomBytes(3).toString("hex")}@shop.example`, name });
  expect(r.status).toBe(201);
  return { id: r.body.user.id as string, email: r.body.user.email as string, password: r.body.password as string };
}
// As it comes through a proxy on this machine, which is believed about whom it speaks for.
const signIn = (who: { email: string; password: string }, ip = "203.0.113.5") =>
  h.app.request(
    "/api/auth/sign-in/email",
    {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ email: who.email, password: who.password }),
    },
    { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
  );
const log = async () =>
  (await root.get("/api/v1/security-log")).body.entries as {
    action: string;
    actor: string | null;
    target: string | null;
    detail: any;
  }[];

// The code an authenticator app shows for a secret, half a minute long (RFC 6238).
function code(uri: string, at = Date.now()): string {
  const bits = [...new URL(uri).searchParams.get("secret")!]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const n = Buffer.alloc(8);
  n.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const d = createHmac("sha1", key).update(n).digest();
  return String((d.readUInt32BE(d[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("B296 the console tells a browser to load only its own code, never to be framed, and to keep nothing of the api", async () => {
  for (const path of ["/api/v1/me", "/api/auth/get-session"]) {
    const res = await h.app.request(path);
    expect(res.headers.get("content-security-policy")).toMatch(/script-src 'self';.*frame-ancestors 'none'/);
    expect([
      res.headers.get("x-content-type-options"),
      res.headers.get("x-frame-options"),
      res.headers.get("cache-control"),
    ]).toEqual(["nosniff", "DENY", "no-store"]);
  }
  // What the library behind sign-in could also do stays shut, for an admin too.
  for (const path of [
    "/sign-up/email",
    "/admin/create-user",
    "/admin/impersonate-user",
    "/admin/list-users",
    "/update-user",
    "/request-password-reset",
  ])
    expect((await post(h.app, `/api/auth${path}`, {}, root.headers)).status, path).toBe(404);
});

test("B297 guessing a password stops after a few tries, for that address and account, and the wait ends", async () => {
  const [mia, ana] = [await add("mia"), await add("ana")];
  for (let i = 0; i < 8; i++) expect((await signIn({ ...mia, password: `wrong-guess-${i}` })).status).toBe(401);
  // Even the right one now, from there. From elsewhere, and for someone else, nothing changed.
  const held = await signIn(mia);
  expect([held.status, (await held.json()) as unknown]).toEqual([
    429,
    { message: expect.stringMatching(/Wait 1[45] minutes/) },
  ]);
  expect((await signIn(mia, "198.51.100.7")).status).toBe(200);
  expect((await signIn(ana)).status).toBe(200);
  clock += 16 * 60_000;
  expect((await signIn(mia)).status).toBe(200);
  const seen = await log();
  expect(seen.filter((e) => e.action === "sign-in.failed" && e.detail?.email === mia.email)).toHaveLength(8);
  // A made up address is counted and never kept.
  await signIn({ email: "my-password-by-mistake@x.example", password: "wrong-wrong-wrong" });
  expect(JSON.stringify(await log())).not.toContain("my-password-by-mistake");
});

test("B297 no way round the count: many tries at once, a form, or a session guessing its own password", async () => {
  const eve = await add("eve");
  const burst = await Promise.all(
    Array.from({ length: 30 }, (_, i) => signIn({ ...eve, password: `wrong-guess-${i}` }, "203.0.113.60")),
  );
  expect(burst.filter((r) => r.status === 401)).toHaveLength(8);
  expect(burst.filter((r) => r.status === 429)).toHaveLength(22);
  // One home's IPv6 addresses are one place.
  for (let i = 0; i < 8; i++)
    expect((await signIn({ ...eve, password: "wrong-wrong-wrong" }, `2001:db8:1:2::${i + 1}`)).status).toBe(401);
  expect((await signIn(eve, "2001:db8:1:2:ffff::9")).status).toBe(429);
  const form = await h.app.request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email: eve.email, password: eve.password }).toString(),
  });
  expect(form.status).toBe(415);

  const session = { cookie: cookies(await signIn(eve, "203.0.113.61")) };
  const change = (currentPassword: string) =>
    post(h.app, "/api/auth/change-password", { currentPassword, newPassword: "a-new-long-password" }, session);
  for (let i = 0; i < 8; i++) expect((await change(`wrong-guess-${i}`)).status).toBe(400);
  expect((await change(eve.password)).status).toBe(429);
  expect((await log())[0]).toMatchObject({ actor: eve.email, action: "password.wrong" });
});

test("B297 a stranger's wrong codes hold up nobody else's second step", async () => {
  const kai = await add("kai");
  const session = { cookie: cookies(await signIn(kai)) };
  const on = (await (await post(h.app, "/api/auth/two-factor/enable", { password: kai.password }, session)).json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  await post(h.app, "/api/auth/two-factor/verify-totp", { code: code(on.totpURI) }, session);
  for (let i = 0; i < 50; i++) await post(h.app, "/api/auth/two-factor/verify-totp", { code: "000000" });
  const half = { cookie: cookies(await signIn(kai)) };
  expect((await post(h.app, "/api/auth/two-factor/verify-backup-code", { code: on.backupCodes[0] }, half)).status).toBe(
    200,
  );
});

test("B298 a second step guards the password, and an admin can ask it of everyone", async () => {
  const leo = await add("leo");
  const first = await signIn(leo);
  const session = { origin: ORIGIN, cookie: cookies(first) };
  const on = (await (await post(h.app, "/api/auth/two-factor/enable", { password: leo.password }, session)).json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  expect((await post(h.app, "/api/auth/two-factor/verify-totp", { code: code(on.totpURI) }, session)).status).toBe(200);

  expect((await log())[0]).toMatchObject({ actor: leo.email, action: "two-step.on" });
  // The password alone opens nothing now.
  const half = await signIn(leo);
  expect(await half.json()).toMatchObject({ twoFactorRedirect: true });
  expect((await h.app.request("/api/v1/me", { headers: { cookie: cookies(half) } })).status).toBe(401);
  expect(
    (await post(h.app, "/api/auth/two-factor/verify-totp", { code: "000000" }, { cookie: cookies(half) })).status,
  ).toBe(401);
  const whole = await post(
    h.app,
    "/api/auth/two-factor/verify-backup-code",
    { code: on.backupCodes[0] },
    { cookie: cookies(half) },
  );
  expect(whole.status).toBe(200);
  expect((await h.app.request("/api/v1/me", { headers: { cookie: cookies(whole) } })).status).toBe(200);

  // Asked of everyone, by an admin who has it.
  expect((await root.put("/api/v1/accounts/require-two-step", { on: true })).body.error.message).toMatch(
    /for yourself first/,
  );
  const made = await h.user("boss", { admin: true, password: "boss-password-long" });
  const mine = (await (
    await post(h.app, "/api/auth/two-factor/enable", { password: "boss-password-long" }, made.headers)
  ).json()) as { totpURI: string };
  const again = await post(h.app, "/api/auth/two-factor/verify-totp", { code: code(mine.totpURI) }, made.headers);
  const boss = {
    origin: ORIGIN,
    "content-type": "application/json",
    cookie: cookies(again) || made.headers["cookie"]!,
  };
  expect(
    (await h.app.request("/api/v1/accounts/require-two-step", { method: "PUT", headers: boss, body: '{"on":true}' }))
      .status,
  ).toBe(200);
  const noa = await add2(boss, "noa");
  const in_ = { cookie: cookies(await signIn(noa)) };
  const refused = await h.app.request("/api/v1/workspaces", { headers: in_ });
  expect([refused.status, await refused.json()]).toEqual([
    403,
    { error: { message: expect.stringMatching(/two-step/), code: "two_step" } },
  ]);
  expect(await (await h.app.request("/api/v1/me", { headers: in_ })).json()).toMatchObject({ owesTwoStep: true });
  expect(
    (await h.app.request("/api/v1/accounts/require-two-step", { method: "PUT", headers: boss, body: '{"on":false}' }))
      .status,
  ).toBe(200);
  expect((await h.app.request("/api/v1/workspaces", { headers: in_ })).status).toBe(200);
});
async function add2(headers: Record<string, string>, name: string) {
  const r = (await (
    await post(
      h.app,
      "/api/v1/users",
      { email: `${name}-${randomBytes(3).toString("hex")}@shop.example`, name },
      headers,
    )
  ).json()) as { user: { id: string; email: string }; password: string };
  return { ...r.user, password: r.password };
}

test("B299 an account turned off is out at once, with its API keys, and one reset gets a new password", async () => {
  const w = await h.workspace({ kim: { role: "marketer" } });
  const kim = w.users.kim!;
  const key = (await kim.post(`${w.path}/keys`, { name: "script" })).body.key;
  const byKey = () => h.app.request(`${w.path}/draft`, { headers: { authorization: `Bearer ${key}` } });
  expect((await byKey()).status).toBe(200);
  const list = (await root.get("/api/v1/accounts")).body.accounts;
  const row = list.find((a: any) => a.email === kim.email);
  expect(row).toMatchObject({
    enabled: true,
    admin: false,
    twoStep: false,
    password: true,
    company: false,
    workspaces: [{ role: "marketer" }],
  });
  expect((await kim.get("/api/v1/accounts")).status).toBe(403);

  expect((await root.patch(`/api/v1/accounts/${row.id}`, { enabled: false })).status).toBe(200);
  expect((await kim.get("/api/v1/workspaces")).status).toBe(401);
  expect((await byKey()).status).toBe(401);
  expect((await root.patch(`/api/v1/accounts/${row.id}`, { enabled: true })).status).toBe(200);
  expect((await byKey()).status).toBe(200);
  const fresh = await root.post(`/api/v1/accounts/${row.id}/reset`);
  // Whoever was in there may have made the key.
  expect((await byKey()).status).toBe(401);
  expect((await signIn({ email: kim.email, password: fresh.body.password })).status).toBe(200);
  // Nobody turns themselves off, so one admin always stays.
  const me = (await root.get("/api/v1/accounts")).body.accounts.find((a: any) => a.email === root.email);
  expect((await root.patch(`/api/v1/accounts/${me.id}`, { admin: false })).status).toBe(409);

  // B300: all of it is written down, and can be taken away as a spreadsheet.
  expect((await log()).filter((e) => e.target === kim.email).map((e) => [e.actor, e.action])).toEqual([
    [root.email, "account.reset"],
    [root.email, "account.on"],
    [root.email, "account.off"],
  ]);
  const sheet = await root.get("/api/v1/security-log.csv");
  expect(sheet.text.split("\r\n")[0]).toBe("at,who,action,about,address,detail");
  expect(sheet.text).toContain(`${root.email},account.off,${kim.email}`);
  expect((await kim.get("/api/v1/security-log")).status).toBeGreaterThanOrEqual(401);
});

test("B299 an admin's API key is for its workspace, and does nothing to the install", async () => {
  const w = await h.workspace({ mo: { role: "owner" } });
  const list = (await root.get("/api/v1/accounts")).body.accounts;
  const id = (email: string) => list.find((a: any) => a.email === email).id;
  await root.patch(`/api/v1/accounts/${id(w.users.mo!.email)}`, { admin: true });
  const key = (await w.users.mo!.post(`${w.path}/keys`, { name: "ci" })).body.key;
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  expect((await h.app.request(`${w.path}/draft`, { headers })).status).toBe(200);
  for (const [method, path] of [
    ["GET", "/accounts"],
    ["GET", "/security-log.csv"],
    ["POST", `/accounts/${id(root.email)}/reset`],
    ["POST", "/users"],
  ] as const)
    expect(
      (await h.app.request(`/api/v1${path}`, { method, headers, ...(method === "POST" && { body: "{}" }) })).status,
      path,
    ).toBe(403);
});

test("B299 an open live view ends when its viewer is taken out", async () => {
  const auth = createAuth({ pool: h.t.db.$client, secret: randomBytes(32).toString("hex"), baseURL: ORIGIN });
  const app = createApi({
    db: h.t.db,
    auth,
    catalogue,
    secretKey: randomBytes(32),
    publicUrl: ORIGIN,
    now: () => new Date(),
    tail: new Tail(h.t.db),
    recheckMs: 50,
  });
  const w = await h.workspace({ lu: { role: "owner" }, vi: { role: "viewer" } });
  const key = (await w.users.vi!.post(`${w.path}/keys`, { name: "tail" })).body.key;
  const res = await app.request(`${w.path}/tail`, { headers: { authorization: `Bearer ${key}` } });
  expect(res.status).toBe(200);
  const people = (await w.users.lu!.get(`${w.path}/members`)).body.members;
  expect(
    (await w.users.lu!.del(`${w.path}/members/${people.find((m: any) => m.email === w.users.vi!.email).userId}`))
      .status,
  ).toBeLessThan(300);
  const reader = res.body!.getReader();
  while (!(await reader.read()).done);
});

// A pretend identity provider: discovery, keys, and a token for whoever comes through.
async function provider() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let claims: Record<string, unknown> = {};
  let nonce: string | null = null;
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const server = createServer((req, res) => {
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const json = (o: unknown) => res.setHeader("content-type", "application/json").end(JSON.stringify(o));
    if (req.url === "/.well-known/openid-configuration")
      return json({
        issuer: at,
        authorization_endpoint: `${at}/authorize`,
        token_endpoint: `${at}/token`,
        jwks_uri: `${at}/keys`,
        userinfo_endpoint: `${at}/userinfo`,
        id_token_signing_alg_values_supported: ["RS256"],
      });
    if (req.url === "/keys")
      return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] });
    if (req.url === "/userinfo") return json(claims);
    const now = Math.floor(Date.now() / 1000);
    const head = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64({ iss: at, aud: "olanva", iat: now, exp: now + 300, ...(nonce && { nonce }), ...claims })}`;
    return json({
      access_token: "a",
      token_type: "Bearer",
      expires_in: 300,
      id_token: `${head}.${createSign("RSA-SHA256").update(head).sign(privateKey, "base64url")}`,
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const env = {
    OLANVA_SSO_ISSUER: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    OLANVA_SSO_CLIENT_ID: "olanva",
    OLANVA_SSO_CLIENT_SECRET: "s",
    OLANVA_SSO_NAME: "Acme",
  };
  const through = async (app: App, who: Record<string, unknown>) => {
    claims = who;
    const start = await post(app, "/api/auth/sign-in/social", { provider: "sso", callbackURL: "/" });
    const to = new URL(((await start.json()) as { url: string }).url);
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    nonce = to.searchParams.get("nonce");
    return app.request(`/api/auth/callback/sso?code=c&state=${encodeURIComponent(to.searchParams.get("state")!)}`, {
      headers: { cookie: cookies(start) },
    });
  };
  return { env, through, close: () => server.close() };
}

test("B301 people sign in through their company, only into an account they have, and passwords can be turned off", async () => {
  const idp = await provider();
  try {
    const sso = ssoFromEnv({ ...idp.env, OLANVA_SSO_ONLY: "true" })!;
    const auth = createAuth({ pool: h.t.db.$client, secret: randomBytes(32).toString("hex"), baseURL: ORIGIN, sso });
    const app = createApi({
      db: h.t.db,
      auth,
      catalogue,
      secretKey: randomBytes(32),
      publicUrl: ORIGIN,
      now: () => new Date(),
      tail: new Tail(h.t.db),
      sso,
    });
    expect(await (await app.request("/api/sign-in")).json()).toEqual({
      password: false,
      company: "Acme",
      first: false,
    });
    const zoe = await add("zoe");
    expect(
      (await post(app, "/api/auth/sign-in/email", { email: zoe.email, password: zoe.password })).status,
    ).toBeGreaterThanOrEqual(400);

    const through = (who: Record<string, unknown>) => idp.through(app, who);
    // An email the provider hasn't checked could be anyone's, so it opens nobody's account.
    const unsure = await through({ sub: "z0", email: zoe.email, email_verified: false, name: "Not Zoe" });
    expect((await app.request("/api/v1/me", { headers: { cookie: cookies(unsure) } })).status).toBe(401);
    const back = await through({ sub: "z1", email: zoe.email, email_verified: true, name: "Zoe" });
    // The company has its own second step, so she owes none here.
    await asSystem(h.t.db, (tx) =>
      tx
        .insert(instanceSettings)
        .values({ key: "require_two_step", value: true, updatedBy: "test", updatedAt: new Date() })
        .onConflictDoUpdate({ target: instanceSettings.key, set: { value: true } }),
    );
    expect(await (await app.request("/api/v1/me", { headers: { cookie: cookies(back) } })).json()).toMatchObject({
      owesTwoStep: false,
    });
    await asSystem(h.t.db, (tx) => tx.update(instanceSettings).set({ value: false }));
    expect(
      (await app.request("/api/v1/me", { headers: { cookie: cookies(back) } })).status,
      `${back.status} ${back.headers.get("location")}`,
    ).toBe(200);
    // Someone the company knows and this install doesn't.
    const stranger = await through({ sub: "z2", email: "stranger@acme.example", email_verified: true, name: "S" });
    expect((await app.request("/api/v1/me", { headers: { cookie: cookies(stranger) } })).status).toBe(401);
  } finally {
    idp.close();
  }
  expect(() => ssoFromEnv({ OLANVA_SSO_ONLY: "true" })).toThrow(/nobody could sign in/);
  expect(() =>
    ssoFromEnv({
      OLANVA_SSO_ISSUER: "https://login.microsoftonline.com/common/v2.0",
      OLANVA_SSO_CLIENT_ID: "a",
      OLANVA_SSO_CLIENT_SECRET: "b",
    }),
  ).toThrow(/tenant/);
  expect(() =>
    ssoFromEnv({
      OLANVA_SSO_ISSUER: "http://login.acme.example",
      OLANVA_SSO_CLIENT_ID: "a",
      OLANVA_SSO_CLIENT_SECRET: "b",
    }),
  ).toThrow(/https/);
});

test("B310 the company's directory says who is in a group, as long as the sign-in lasts", async () => {
  const idp = await provider();
  try {
    const sso = ssoFromEnv({ ...idp.env, OLANVA_SSO_GROUPS_CLAIM: "teams" })!;
    const auth = createAuth({ pool: h.t.db.$client, secret: randomBytes(32).toString("hex"), baseURL: ORIGIN, sso });
    let at = Date.now();
    const app = createApi({
      db: h.t.db,
      auth,
      catalogue,
      secretKey: randomBytes(32),
      publicUrl: ORIGIN,
      now: () => new Date(at),
      tail: new Tail(h.t.db),
      sso,
      sessionHours: 12,
    });
    const [w, ned] = [await h.workspace(), await add("ned")];
    const g = (await root.post("/api/v1/groups", { name: "EU" })).body.group.id;
    await root.put(`/api/v1/groups/${g}/workspaces/${w.ws}`);
    for (const [name, role] of [
      ["Marketing/EU", "marketer"],
      ["Everyone", "reports"],
    ])
      expect((await root.put(`/api/v1/groups/${g}/directory`, { name, role })).status).toBe(200);
    const come = async (teams: unknown) => ({
      cookie: cookies(
        await idp.through(app, {
          sub: "n1",
          email: ned.email,
          email_verified: true,
          name: "Ned",
          ...(teams !== undefined && { teams }),
        }),
      ),
    });
    const role = async (headers: Record<string, string>) =>
      (
        (await (await app.request("/api/v1/workspaces", { headers })).json()) as { workspaces: { role: string }[] }
      ).workspaces?.map((x) => x.role);

    // In both, they have the most either gives. Moved, they have what is left at the next sign-in.
    const first = await come(["Everyone", "Marketing/EU"]);
    expect(await role(first)).toEqual(["marketer"]);
    expect((await root.get(`${w.path}/members`)).status).toBe(404);
    expect(
      (await w.users.owner!.get(`${w.path}/members`)).body.members.find((m: any) => m.email === ned.email),
    ).toMatchObject({ role: "marketer", group: "EU", directory: true });
    expect(await role(await come(["Everyone"]))).toEqual(["reports"]);
    expect(await role(await come(undefined))).toEqual([]);
    // A rule changed here counts at once.
    const back = await come("Everyone");
    expect((await root.del(`/api/v1/groups/${g}/directory?name=Everyone`)).status).toBe(204);
    expect(await role(back)).toEqual([]);
    // The provider's tokens aren't kept once read.
    expect(
      (
        await asSystem(h.t.db, (tx) =>
          tx.execute(
            sql`select 1 from auth.account where "providerId" = 'sso' and "idToken" is not null and "userId" = ${ned.id}`,
          ),
        )
      ).rows,
    ).toHaveLength(0);

    // After it, the company is asked again, and nobody the directory named can be the only owner.
    at += 13 * 3_600_000;
    expect((await app.request("/api/v1/me", { headers: back })).status).toBe(401);
    await root.put(`/api/v1/groups/${g}/directory`, { name: "Everyone", role: "owner" });
    await come(["Everyone"]);
    const only = (await w.users.owner!.get(`${w.path}/members`)).body.members.find(
      (m: any) => m.email === w.users.owner!.email,
    );
    expect((await w.users.owner!.del(`${w.path}/members/${only.userId}`)).status).toBe(409);
  } finally {
    idp.close();
  }
});

test("B304 monitoring reads what is waiting with its own token, and nothing else opens it", async () => {
  const auth = createAuth({ pool: h.t.db.$client, secret: randomBytes(32).toString("hex"), baseURL: ORIGIN });
  const deps = {
    db: h.t.db,
    auth,
    catalogue,
    secretKey: randomBytes(32),
    publicUrl: ORIGIN,
    now: () => new Date(),
    tail: new Tail(h.t.db),
  };
  const app = createApi({ ...deps, metricsToken: "s3cret", disk: async () => ({ free: 5e9, size: 4e10 }) });
  const read = (headers: Record<string, string>) => app.request("/metrics", { headers });
  expect((await read({})).status).toBe(401);
  expect((await read({ authorization: "Bearer wrong" })).status).toBe(401);
  const ok = await read({ authorization: "Bearer s3cret" });
  expect(ok.status).toBe(200);
  const text = await ok.text();
  expect(text).toMatch(/^olanva_events_waiting \d+$/m);
  expect(text).toMatch(/^olanva_disk_free_bytes 5000000000$/m);
  expect((await createApi(deps).request("/metrics", { headers: { authorization: "Bearer s3cret" } })).status).toBe(404);
});

test("B384 while nobody has an account, the code from the logs makes the first one, once, and tries are counted", async () => {
  const fresh = await harness(() => new Date(clock));
  try {
    const code = firstCode(fresh.auth.options.secret);
    const make = (b: object) =>
      post(fresh.app, "/api/first-account", { code, email: "ann@shop.example", password: "a long password", ...b });
    const first = async () => ((await (await fresh.app.request("/api/sign-in")).json()) as { first: boolean }).first;
    expect(await first()).toBe(true);
    expect((await make({ code: "0000-0000-0000" })).status).toBe(403);
    expect((await make({ password: "short" })).status).toBe(400);
    expect(
      (await fresh.app.request("/api/first-account", { method: "POST", body: JSON.stringify({ code }) })).status,
    ).toBe(400);

    // Two at once with the code, typed as people do. One is first.
    const both = await Promise.all([make({ code: code.toLowerCase() }), make({ email: "bob@shop.example" })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await first()).toBe(false);
    const { rows } = await fresh.t.db.$client.query(`select email, role from auth."user"`);
    expect(rows).toEqual([{ email: expect.any(String), role: "admin" }]);
    const [one] = rows as { email: string }[];
    const inside = await post(fresh.app, "/api/auth/sign-in/email", { email: one!.email, password: "a long password" });
    expect(inside.status).toBe(200);

    for (let i = 0; i < 8; i++) await make({ code: "0000-0000-0000" });
    expect((await make({})).status).toBe(429);
  } finally {
    await fresh.close();
  }
});

test("B299 two admins who turn each other off at the same moment leave one of them", async () => {
  for (let i = 0; i < 8; i++) {
    const two = [await h.user("one", { admin: true }), await h.user("two", { admin: true })] as const;
    const list = (await root.get("/api/v1/accounts")).body.accounts as { id: string; email: string }[];
    const id = (c: Client) => list.find((a) => a.email === c.email.toLowerCase())!.id;
    await Promise.all([
      two[0].patch(`/api/v1/accounts/${id(two[1])}`, { enabled: false }),
      two[1].patch(`/api/v1/accounts/${id(two[0])}`, { enabled: false }),
    ]);
    const after = (await root.get("/api/v1/accounts")).body.accounts as { id: string; enabled: boolean }[];
    expect(after.filter((a) => two.some((c) => id(c) === a.id) && a.enabled)).toHaveLength(1);
  }
});
