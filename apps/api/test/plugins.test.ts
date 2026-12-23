import { runInNewContext } from "node:vm";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { asSystem, pluginFiles, plugins } from "@olanva/db";
import { browserParts, catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { applyBlocks, PluginIndex, Plugins } from "@olanva/plugins";
import { seedSource } from "@olanva/testkit";
import { deliverDue } from "@olanva/worker";
import { harness, type Client } from "./harness.js";
import { adding, integrityOf, pack } from "./pack.js";
import { consent, shop } from "./shop.js";

vi.setConfig({ testTimeout: 30_000 });

// What the plugin sent, by the settings and secret it was given.
const sent: unknown[] = [];

const packageOf = (name: string, version: string, olanva: unknown) =>
  JSON.stringify({ name, version, type: "module", exports: "./index.js", ...(olanva !== undefined && { olanva }) });
const ACME = pack({
  "package.json": packageOf("olanva-acme", "1.0.0", {
    kit: ">=0.1.0",
    modules: [
      {
        kind: "destination",
        name: "acme",
        title: "Acme Analytics",
        hosts: ["api.acme.example", "cdn.acme.example"],
        purposes: ["analytics"],
        browser: "browser/acme.js",
      },
    ],
  }),
  "index.js": `import { z } from "zod";
export const olanva = { destinations: [{
  name: "acme", title: "Acme Analytics", category: "analytics", settings: z.object({ siteId: z.string(), apiKey: z.string() }), secrets: ["apiKey"],
  defaultPath: "browser", browser: true, map: (e) => e, validate: () => [], maxEventAgeMs: 86400000,
  server: { batchSize: 10, send: (p, s, ctx) => Promise.all(p.map((e) => ctx.fetch("https://api.acme.example/in", { method: "POST", body: JSON.stringify({ event: e.messageId, siteId: s.siteId, apiKey: s.apiKey }) }).then((r) => ({ ok: r.ok })))) },
}] };`,
  "browser/acme.js": "/* the acme browser part */\n",
});
// Each version marks what it sends.
const bolt = (version: string) =>
  pack({
    "package.json": packageOf("olanva-bolt", version, {
      kit: ">=0.1.0",
      modules: [
        {
          kind: "destination",
          name: "bolt",
          title: "Bolt",
          hosts: ["api.bolt.example"],
          purposes: ["analytics"],
          browser: "part.js",
        },
      ],
    }),
    "index.js": `import { z } from "zod";
export const olanva = { destinations: [{
  name: "bolt", title: "Bolt", category: "analytics", settings: z.object({}), secrets: [],
  defaultPath: "server", browser: true, map: (e) => e, validate: () => [], maxEventAgeMs: 86400000,
  server: { batchSize: 10, send: (p, s, ctx) => Promise.all(p.map((e) => ctx.fetch("https://api.bolt.example/in", { method: "POST", body: JSON.stringify({ event: e.messageId, bolt: "${version}" }) }).then((r) => ({ ok: r.ok })))) },
}] };`,
    "part.js": `/* bolt ${version} part */\n`,
  });
const plain = (name: string, olanva: unknown) =>
  pack({ "package.json": packageOf(name, "1.0.0", olanva), "index.js": "" });

// Where plugin authors keep their files.
const files = new Map<string, Response>();
const web: typeof fetch = async (input) =>
  files.get(String(input))?.clone() ?? new Response("Not Found", { status: 404 });
// The tools the plugins send to.
const tools: typeof fetch = async (_, init) => (sent.push(JSON.parse(String(init?.body))), new Response("ok"));

let h: Awaited<ReturnType<typeof harness>>;
// The plugin index the api reads (D37), a file this test writes.
let indexFile: string;
let index: PluginIndex;
let dir: string;
// The api's own plugins, kept in step as a running process keeps them.
let running: Plugins;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "olanva-plugins-"));
  indexFile = join(dir, "index.json");
  index = new PluginIndex(indexFile);
  h = await harness(
    () => new Date(),
    web,
    (db) => (running = new Plugins(db, { dir: join(dir, "api"), retryMs: 0 })),
    index,
  );
});
afterAll(async () => {
  await h.close();
  await rm(dir, { recursive: true, force: true });
});

const look = async (who: Client, file: Buffer) => {
  const res = await h.app.request("/api/v1/plugins/file/inspect", {
    method: "POST",
    headers: who.headers,
    body: new Uint8Array(file),
  });
  return { status: res.status, body: (await res.json()) as any };
};
async function add(who: Client, file: Buffer, allow = ["send"]) {
  const res = await h.app.request(`/api/v1${adding(file, allow)}`, {
    method: "POST",
    headers: who.headers,
    body: new Uint8Array(file),
  });
  await running.sync();
  return { status: res.status, body: (await res.json()) as any };
}
// Another process starting with nothing on its disk, so it reads the kept file.
let starts = 0;
const start = async () => {
  delete catalogue["olanva-acme:acme"];
  browserParts.delete("acme");
  return new Plugins(h.t.db, { dir: join(dir, `p${starts++}`) }).sync();
};
// The kept file as something else, or as it was.
const keepAs = (body: Buffer) =>
  asSystem(h.t.db, (tx) => tx.update(pluginFiles).set({ body }).where(eq(pluginFiles.package, "olanva-acme")));

test("B201 installing a plugin shows the hosts it calls and the purposes it needs, and its browser part stays off the site until an admin enables it", async () => {
  const w = await h.workspace({ mia: { role: "owner" } });
  const admin = w.users.owner!;
  const mia = w.users.mia!;

  // Only an instance admin manages plugins.
  expect((await look(mia, ACME)).status).toBe(403);
  const seen = await look(admin, ACME);
  expect(seen.status).toBe(200);
  expect(seen.body.plugin.manifest.modules[0]).toMatchObject({
    hosts: ["api.acme.example", "cdn.acme.example"],
    purposes: ["analytics"],
    browser: "browser/acme.js",
  });
  // A package that declares no modules is not a plugin.
  expect((await look(admin, plain("left-pad", undefined))).body.error.message).toMatch(/not an Olanva plugin/);
  // What is kept is what the admin was shown.
  const other = await h.app.request("/api/v1/plugins/file?integrity=sha512-other&allow=send", {
    method: "POST",
    headers: admin.headers,
    body: new Uint8Array(ACME),
  });
  expect(other.status).toBe(409);

  // The plugin loads, server only.
  expect((await add(admin, ACME)).status).toBe(201);
  expect(running.loaded).toEqual([
    { package: "olanva-acme", version: "1.0.0", integrity: integrityOf(ACME), allowed: "send", status: "loaded" },
  ]);
  expect(catalogue["olanva-acme:acme"]).toMatchObject({ defaultPath: "server", purposes: ["analytics"] });
  expect(catalogue["olanva-acme:acme"]).not.toHaveProperty("browser");

  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const acme = { module: "olanva-acme:acme", settings: { siteId: "s1" }, purposes: ["analytics"] };
  // The plugin's own schema says which secret it needs.
  expect((await admin.put(`${w.path}/draft`, { config: { v: 1, destinations: { acme } } })).status).toBe(200);
  expect((await admin.post(`${w.path}/publish`)).body.error.issues).toContainEqual({
    path: "destinations.acme.connection",
    message: "Acme Analytics needs a connection with apiKey",
  });
  expect(
    (await admin.put(`${w.path}/connections/acme`, { module: "olanva-acme:acme", secrets: { apiKey: "k-123" } }))
      .status,
  ).toBe(200);
  expect(
    (await admin.put(`${w.path}/draft`, { config: { v: 1, destinations: { acme: { ...acme, connection: "acme" } } } }))
      .status,
  ).toBe(200);
  expect((await admin.post(`${w.path}/publish`)).status).toBe(200);
  const sdk = async () => (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  expect(await sdk()).not.toContain("the acme browser part");

  // The admin enables the browser part, and it reaches the site.
  expect((await mia.patch("/api/v1/plugins", { package: "olanva-acme", allow: ["send", "script"] })).status).toBe(403);
  expect((await admin.patch("/api/v1/plugins", { package: "olanva-acme", allow: ["send", "script"] })).status).toBe(
    200,
  );
  await running.sync();
  expect(await sdk()).toContain("the acme browser part");

  // Removing it is refused while a workspace uses it.
  expect((await admin.del("/api/v1/plugins?package=olanva-acme")).body.error.message).toMatch(/still uses olanva-acme/);
  expect((await admin.put(`${w.path}/draft`, { config: { v: 1, destinations: {} } })).status).toBe(200);
  expect((await admin.post(`${w.path}/publish`)).status).toBeLessThan(300);
});

test("B341 a plugin that watches the site brings nothing in until an admin allows both the data and its script", async () => {
  const w = await h.workspace({});
  const admin = w.users.owner!;
  const quiz = (page: object, module = "") =>
    pack({
      "package.json": packageOf("olanva-quiz", "1.0.0", {
        kit: ">=0.1.0",
        source: "https://code.example/quiz",
        modules: [{ kind: "source", name: "quiz", title: "Quiz", hosts: [], purposes: [], ...page }],
      }),
      "index.js": `import { z } from "zod";
import { eventSetting } from "@olanva/plugin-kit";
export const olanva = { sources: [{ name: "quiz", title: "Quiz", kind: "page", settings: z.object({ event: eventSetting("Lead Created") }), secrets: [], ${module} }] };`,
      "part.js": "/* the quiz part */\n",
    });
  const script = { browser: "part.js" };
  // It has to say it runs a script, and can't hold a secret, as a page shows everything it has.
  expect((await add(admin, quiz({}), ["bring"])).body.error.message).toMatch(/names no script for it/);
  expect((await add(admin, quiz(script, 'secrets: ["key"]'), ["bring", "script"])).body.error.message).toMatch(
    /can't have secrets/,
  );

  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const sdk = async () => (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  const connect = () =>
    admin.post(`${w.path}/sources`, { name: "quiz", type: "connector", module: "olanva-quiz:quiz" });
  expect((await add(admin, quiz(script), ["bring"])).status).toBe(201);
  expect((await connect()).body.error.message).toBe("olanva-quiz:quiz is not a source here. See Tools");
  expect((await admin.patch("/api/v1/plugins", { package: "olanva-quiz", allow: ["bring", "script"] })).status).toBe(
    200,
  );
  await running.sync();
  expect(await sdk()).not.toContain("the quiz part");
  // B357: where each says its code is.
  const { connectors } = (await admin.get("/api/v1/source-catalogue")).body;
  const code = (name: string) => connectors.find((c: { name: string }) => c.name === name).code;
  expect([code("olanva-quiz:quiz"), code("tally")]).toEqual([
    "https://code.example/quiz",
    "https://github.com/y3owk1n/olanva/tree/main/integrations/tally",
  ]);
  const { body } = await connect();
  expect(await sdk()).toContain("the quiz part");
  expect(await sdk()).toContain(body.source.id);

  // The script is taken back, and it is off the site at once.
  expect((await admin.patch("/api/v1/plugins", { package: "olanva-quiz", allow: ["bring"] })).status).toBe(200);
  await running.sync();
  expect(await sdk()).not.toContain("the quiz part");
  expect((await admin.del(`${w.path}/sources/${body.source.id}`)).status).toBeLessThan(300);
  expect((await admin.del("/api/v1/plugins?package=olanva-quiz")).status).toBe(200);
  await running.sync();
});

test("B284 a plugin is added from a link to its file, read once, and refused when the file has changed since it was shown", async () => {
  const admin = (await h.workspace({})).users.owner!;
  const url = "https://github.example/acme/releases/download/v1.0.0/bolt.tgz";
  const seen = () => admin.post("/api/v1/plugins/link/inspect", { url });
  expect((await seen()).body.error.message).toBe("github.example answered 404, so there is no file at that link");
  files.set(url, new Response("<html>", { headers: { "content-type": "text/html" } }));
  expect((await seen()).body.error.message).toMatch(/opens a page/);
  expect(
    (await admin.post("/api/v1/plugins/link/inspect", { url: "http://github.example/x.tgz" })).body.error.message,
  ).toMatch(/starts with https/);
  files.set(url, new Response(new Uint8Array(bolt("1.0.0"))));
  const { plugin } = (await seen()).body;
  expect(plugin).toMatchObject({ kind: "file", package: "olanva-bolt", version: "1.0.0" });
  files.set(url, new Response(new Uint8Array(bolt("1.0.1"))));
  expect((await admin.post("/api/v1/plugins/link", { url, integrity: plugin.integrity, allow: ["send"] })).status).toBe(
    409,
  );
  files.set(url, new Response(new Uint8Array(bolt("1.0.0"))));
  expect((await admin.post("/api/v1/plugins/link", { url, integrity: plugin.integrity, allow: ["send"] })).status).toBe(
    201,
  );
  // Kept here, so the link can go.
  files.clear();
  await running.sync();
  expect(running.loaded.find((l) => l.package === "olanva-bolt")).toMatchObject({ status: "loaded", version: "1.0.0" });
  expect((await admin.del("/api/v1/plugins?package=olanva-bolt")).status).toBe(200);
  await running.sync();
});

test("B237 a process runs the file the admin saw or nothing, and says why", async () => {
  await keepAs(bolt("1.0.0"));
  const [loaded] = await start();
  expect(loaded).toMatchObject({
    package: "olanva-acme",
    status: "refused",
    reason: "its integrity hash differs from the one pinned at install",
  });
  expect(catalogue["olanva-acme:acme"]).toBeUndefined();
  await asSystem(h.t.db, (tx) => tx.delete(pluginFiles).where(eq(pluginFiles.package, "olanva-acme")));
  expect((await start())[0]).toMatchObject({ status: "refused", reason: "its file is gone. Add it again" });
  await asSystem(h.t.db, (tx) => tx.insert(pluginFiles).values({ package: "olanva-acme", body: ACME }));
  expect((await start())[0]).toMatchObject({ status: "loaded" });
});

test("B129 a plugin's events go with its own settings and secret, and wait with the reason while it is not loaded", async () => {
  await keepAs(ACME);
  await start();
  const s = await shop(
    h,
    {
      destinations: {
        acme: {
          module: "olanva-acme:acme",
          connection: "acme",
          settings: { siteId: "s2" },
          purposes: ["analytics"],
          events: { "Order Completed": { path: "server" } },
        },
      },
    },
    { acme: { module: "olanva-acme:acme", secrets: { apiKey: "k-456" } } },
    tools,
  );
  expect((await s.publish()).status).toBe(200);
  const deliver = async () => {
    while ((await deliverDue(await s.deps())) > 0);
  };
  const order = (id: string) => ({
    type: "track",
    event: "Order Completed",
    messageId: id,
    anonymousId: "a-1",
    context: consent("analytics"),
  });
  const status = async (id: string) =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ status: string; last_error: { message: string } | null }>(
          sql`select status, last_error from deliveries where workspace_id = ${s.ws} and event_id = ${id}`,
        ),
      )
    ).rows;

  await s.collect([order("o1")]);
  await deliver();
  expect(sent).toContainEqual({ event: "o1", siteId: "s2", apiKey: "k-456" });

  // The plugin fails to load: its event is routed and held, never lost.
  await keepAs(bolt("1.0.0"));
  await start();
  await s.collect([order("o2")]);
  await deliver();
  expect(await status("o2")).toEqual([
    { status: "retrying", last_error: { message: "Acme Analytics is not loaded, see Tools" } },
  ]);

  // Loaded again, the held event goes.
  await keepAs(ACME);
  await start();
  s.clock.now += 86_400_000;
  await deliver();
  expect(await status("o2")).toEqual([expect.objectContaining({ status: "sent" })]);
  expect(sent).toContainEqual({ event: "o2", siteId: "s2", apiKey: "k-456" });
  expect((await s.publish({ destinations: {} })).status).toBe(200);
});

test("B235 a plugin installs, upgrades, reaches the site and is removed while the process runs", async () => {
  const s = await shop(
    h,
    {
      destinations: {
        bolt: {
          module: "olanva-bolt:bolt",
          settings: {},
          purposes: ["analytics"],
          events: { "Order Completed": { path: "server" } },
        },
      },
    },
    {},
    tools,
  );
  const admin = s.users.owner!;
  const install = async (version: string) => expect((await add(admin, bolt(version))).status).toBe(201);
  const listed = async () =>
    (await admin.get("/api/v1/plugins")).body.plugins.find((p: { package: string }) => p.package === "olanva-bolt");
  const deliver = async () => {
    while ((await deliverDue(await s.deps())) > 0);
  };
  const order = (id: string) => ({
    type: "track",
    event: "Order Completed",
    messageId: id,
    anonymousId: "a-1",
    context: consent("analytics"),
  });

  await install("1.0.0");
  expect(await listed()).toMatchObject({ version: "1.0.0", status: "loaded" });
  expect((await s.publish()).status).toBe(200);
  await s.collect([order("b1")]);
  await deliver();
  expect(sent).toContainEqual({ event: "b1", bolt: "1.0.0" });

  // The upgrade runs its own code, not the copy already imported.
  await install("1.1.0");
  expect(await listed()).toMatchObject({ version: "1.1.0", status: "loaded" });
  await s.collect([order("b2")]);
  await deliver();
  expect(sent).toContainEqual({ event: "b2", bolt: "1.1.0" });

  // Its browser part reaches the site, as the new version's.
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], s.ws, "web2");
  const sdk = async () => (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  expect((await admin.patch("/api/v1/plugins", { package: "olanva-bolt", allow: ["send", "script"] })).status).toBe(
    200,
  );
  await running.sync();
  expect(
    (
      await s.publish({
        destinations: {
          bolt: {
            module: "olanva-bolt:bolt",
            settings: {},
            purposes: ["analytics"],
            events: { "*": { path: "browser" } },
          },
        },
      })
    ).status,
  ).toBe(200);
  expect(await sdk()).toContain("bolt 1.1.0 part");

  // Removed once no workspace uses it, and gone from the catalogue.
  expect((await s.publish({ destinations: {} })).status).toBe(200);
  expect((await admin.del("/api/v1/plugins?package=olanva-bolt")).status).toBe(200);
  await running.sync();
  expect(catalogue["olanva-bolt:bolt"]).toBeUndefined();
  expect(browserParts.has("bolt")).toBe(false);
  expect(await listed()).toBeUndefined();
});

test("B236 a plugin names the kit versions it works with, and one outside them neither installs nor loads", async () => {
  const admin = (await h.workspace({})).users.owner!;
  const quiet = { kind: "destination", name: "plain", title: "Plain", hosts: [], purposes: ["analytics"] };
  const seen = (olanva: object) => look(admin, plain("olanva-plain", olanva));
  expect((await seen({ modules: [quiet] })).body.error.message).toMatch(/names no plugin kit versions/);
  expect((await seen({ kit: "^99.0.0", modules: [quiet] })).body.error.message).toMatch(
    /can't run here: it works with plugin kit \^99\.0\.0/,
  );
  // Fields this Olanva doesn't know are left out, not refused.
  const newer = await seen({ kit: ">=0.1.0", sandbox: "strict", modules: [{ ...quiet, icon: "x" }] });
  expect(newer.status).toBe(200);
  expect(newer.body.plugin.manifest).toEqual({ kit: ">=0.1.0", modules: [quiet] });

  // Installed before an upgrade left it outside its range: it stops loading and says why.
  const row = {
    package: "olanva-future",
    version: "1.0.0",
    integrity: "sha512-x",
    modules: {
      kit: "^99.0.0",
      modules: [{ kind: "destination", name: "future", title: "Future", hosts: [], purposes: ["analytics"] }],
    },
    installedBy: "ops@example.com",
    installedAt: new Date(),
  };
  await asSystem(h.t.db, (tx) => tx.insert(plugins).values(row));
  await running.sync();
  expect((await admin.get("/api/v1/plugins")).body.plugins).toContainEqual(
    expect.objectContaining({
      package: "olanva-future",
      status: "refused",
      reason: expect.stringMatching(/plugin kit \^99\.0\.0/),
    }),
  );
  expect(catalogue["future"]).toBeUndefined();
  await asSystem(h.t.db, (tx) => tx.delete(plugins).where(eq(plugins.package, "olanva-future")));
  await running.sync();
});

const entry = (pkg: string, more: object = {}) => ({
  package: pkg,
  title: pkg,
  description: `What ${pkg} does.`,
  owner: "Acme",
  repo: `https://github.com/acme/${pkg}`,
  latest: { version: "1.0.0", url: `https://files.example/${pkg}.tgz`, integrity: integrityOf(Buffer.from(pkg)) },
  modules: [
    {
      kind: "destination",
      name: pkg.replace("olanva-", ""),
      title: pkg.replace("olanva-", "").toUpperCase(),
      category: "messaging",
    },
  ],
  ...more,
});
const writeIndex = async (...plugins: object[]) => {
  await writeFile(indexFile, JSON.stringify({ plugins }));
  await index.refresh();
};

test("B239 the index's plugins are listed until they are here", async () => {
  const w = await h.workspace({ mia: { role: "marketer" } });
  await writeIndex(
    entry("olanva-listed"),
    entry("olanva-checked"),
    entry("@olanva/meta", {
      latest: undefined,
      modules: [{ kind: "destination", name: "meta", title: "Meta", category: "ads" }],
    }),
  );
  // An admin sees what isn't installed yet. Built-ins always are.
  const page = (await w.users.owner!.get("/api/v1/plugins")).body;
  expect(page.index.map((e: { package: string }) => e.package)).toEqual(["olanva-listed", "olanva-checked"]);
  // Anyone adding a destination sees them too.
  const cat = (await w.users.mia!.get("/api/v1/catalogue")).body;
  expect(cat.listed).toContainEqual(
    expect.objectContaining({ package: "olanva-listed", name: "olanva-listed:listed", title: "LISTED", owner: "Acme" }),
  );
  expect(cat.listed).toContainEqual(
    expect.objectContaining({ package: "olanva-checked", name: "olanva-checked:checked" }),
  );
  expect(cat.modules.find((m: { name: string }) => m.name === "meta").plugin).toBeNull();
  // One whose file isn't the one its entry was written for is not added.
  const url = "https://files.example/olanva-bolt.tgz";
  files.set(url, new Response(new Uint8Array(bolt("1.0.0"))));
  await writeIndex(entry("olanva-bolt"));
  expect((await w.users.owner!.post("/api/v1/plugins/link/inspect", { url })).body.error.message).toMatch(
    /not the one the index lists/,
  );
  await writeIndex(entry("olanva-bolt", { latest: { version: "1.0.0", url, integrity: integrityOf(bolt("1.0.0")) } }));
  expect((await w.users.owner!.post("/api/v1/plugins/link/inspect", { url })).status).toBe(200);
  await writeIndex();
  expect((await w.users.mia!.get("/api/v1/catalogue")).body.listed).toEqual([]);
});

test("B240 a version the index blocks cannot be installed, and an installed one stops with the reason, until the index lifts it", async () => {
  const admin = (await h.workspace({})).users.owner!;
  await writeIndex(
    entry("olanva-acme", { blocked: [{ versions: "<1.1.0", reason: "It sent card numbers to its own server." }] }),
  );
  const looked = await look(admin, ACME);
  expect(looked.status).toBe(409);
  expect(looked.body.error.message).toBe(
    "The plugin index blocks olanva-acme@1.0.0: It sent card numbers to its own server.",
  );

  // Installed before the block: every process stops it and says why.
  const row = {
    package: "olanva-unsafe",
    version: "1.0.0",
    integrity: "sha512-x",
    modules: {
      kit: ">=0.1.0",
      modules: [{ kind: "destination", name: "unsafe", title: "Unsafe", hosts: [], purposes: [] }],
    },
    installedBy: "ops@example.com",
    installedAt: new Date(),
  };
  await asSystem(h.t.db, (tx) => tx.insert(plugins).values(row));
  await writeIndex(entry("olanva-unsafe", { blocked: [{ versions: "1.0.0", reason: "It crashes the worker." }] }));
  await applyBlocks(h.t.db, index);
  await running.sync();
  const listed = async () =>
    (await admin.get("/api/v1/plugins")).body.plugins.find((p: { package: string }) => p.package === "olanva-unsafe");
  expect(await listed()).toMatchObject({
    status: "refused",
    reason: "The plugin index blocks this version: It crashes the worker.",
    blocked: "It crashes the worker.",
  });
  expect(catalogue["olanva-unsafe:unsafe"]).toBeUndefined();

  // An index that can't be read changes nothing.
  await rm(indexFile);
  await expect(index.refresh()).rejects.toThrow();
  await applyBlocks(h.t.db, index);
  expect(await listed()).toMatchObject({ blocked: "It crashes the worker." });

  // Lifted, it is no longer blocked.
  await writeIndex(entry("olanva-unsafe"));
  await applyBlocks(h.t.db, index);
  expect(await listed()).toMatchObject({ blocked: null });
  await asSystem(h.t.db, (tx) => tx.delete(plugins).where(eq(plugins.package, "olanva-unsafe")));
  await running.sync();
});

test("B245 an admin chooses which workspaces may use a plugin, and nothing sets it up in the others", async () => {
  await keepAs(ACME);
  await start();
  const secret = { module: "olanva-acme:acme", secrets: { apiKey: "k-1" } };
  const acme = {
    module: "olanva-acme:acme",
    connection: "acme",
    settings: { siteId: "s4" },
    purposes: ["analytics"],
    events: { "Order Completed": { path: "server" } },
  };
  const uses = await shop(h, { destinations: { acme } }, { acme: secret });
  const other = await h.workspace({ mia: { role: "marketer" } });
  const admin = uses.users.owner!;
  expect((await uses.publish()).status).toBe(200);
  const choose = (who: typeof admin, workspaces: string[] | null) =>
    who.put("/api/v1/plugins/workspaces", { package: "olanva-acme", workspaces });

  expect((await choose(other.users.mia!, null)).status).toBe(403);
  // Not taken from a workspace that uses it.
  expect((await choose(admin, [other.ws])).body.error.message).toMatch(/still uses it/);
  expect((await choose(admin, [uses.ws])).status).toBe(200);

  const seen = async () =>
    (await other.users.mia!.get("/api/v1/catalogue")).body.modules.find(
      (m: { name: string }) => m.name === "olanva-acme:acme",
    ).plugin;
  expect(await seen()).toMatchObject({ workspaces: [] });
  const refused = "Acme Analytics is not turned on for this workspace. An admin turns it on under Tools";
  expect((await other.users.mia!.put(`${other.path}/connections/acme`, secret)).body.error.message).toBe(refused);
  expect(
    (await other.users.owner!.put(`${other.path}/draft`, { config: { v: 1, destinations: { acme } } })).status,
  ).toBe(200);
  expect((await other.users.owner!.post(`${other.path}/publish`)).body.error.issues).toContainEqual({
    path: "destinations.acme.module",
    message: refused,
  });
  expect((await other.users.owner!.put(`${other.path}/draft`, { config: { v: 1, destinations: {} } })).status).toBe(
    200,
  );

  // Nor does a rollback bring it back once it is taken away.
  expect((await uses.publish({ destinations: {} })).status).toBe(200);
  expect((await choose(admin, [])).status).toBe(200);
  expect((await admin.post(`${uses.path}/rollback`, { version: 1, reason: "back" })).body.error.message).toContain(
    refused,
  );

  // Every workspace again.
  expect((await choose(admin, null)).status).toBe(200);
  expect(await seen()).toMatchObject({ workspaces: null });
  expect((await other.users.mia!.put(`${other.path}/connections/acme`, secret)).status).toBe(200);
  // Left with nothing saved, as the next test counts what is.
  expect((await other.users.mia!.del(`${other.path}/connections/acme`)).status).toBe(204);
});

test("B241 B242 a stopped plugin's destination says so and holds nothing else up, and removing the plugin ends what waits and deletes its keys", async () => {
  await keepAs(ACME);
  await start();
  const acme = {
    module: "olanva-acme:acme",
    connection: "acme",
    settings: { siteId: "s3" },
    purposes: ["analytics"],
    events: { "Order Completed": { path: "server" } },
  };
  const s = await shop(
    h,
    { destinations: { acme } },
    { acme: { module: "olanva-acme:acme", secrets: { apiKey: "k-789" } } },
  );
  expect((await s.publish()).status).toBe(200);
  const deliver = async () => {
    while ((await deliverDue(await s.deps())) > 0);
  };
  const row = async (id: string) =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ status: string; skip_reason: string | null }>(
          sql`select status, skip_reason from deliveries where workspace_id = ${s.ws} and event_id = ${id}`,
        ),
      )
    ).rows;
  const order = (id: string) => ({
    type: "track",
    event: "Order Completed",
    messageId: id,
    anonymousId: "a-1",
    context: consent("analytics"),
  });

  // Stopped: named as such, its event waits, and another change still publishes.
  await keepAs(bolt("1.0.0"));
  await start();
  expect((await s.users.owner!.get("/api/v1/catalogue")).body.stopped).toContainEqual({
    kind: "destination",
    name: "olanva-acme:acme",
    title: "Acme Analytics",
    package: "olanva-acme",
    off: false,
  });
  await s.collect([order("r1")]);
  await deliver();
  expect(await row("r1")).toEqual([{ status: "retrying", skip_reason: null }]);
  expect((await s.publish({ destinations: { acme }, plan: { "Order Completed": {} } })).status).toBe(200);

  const admin = s.users.owner!;
  expect((await admin.del("/api/v1/plugins?package=olanva-acme")).status).toBe(409);
  // B243, B244: the overview says which tool stopped, and the tools page who to ask before removing it.
  const seen = (await admin.get("/api/v1/overview")).body.workspaces.find((w: { id: string }) => w.id === s.ws);
  expect(seen).toMatchObject({ events: 1, destinations: [{ name: "acme", title: "Acme Analytics", stopped: true }] });
  expect(seen.hours.at(-1)).toBe(1);
  expect(
    (await admin.get("/api/v1/plugins")).body.plugins.find((p: { package: string }) => p.package === "olanva-acme")
      .usedBy,
  ).toHaveLength(1);
  expect((await s.publish({ destinations: {} })).status).toBe(200);
  const removed = await admin.del("/api/v1/plugins?package=olanva-acme");
  expect(removed.body.message).toBe("Removed. 1 waiting event won't be sent.");
  expect(await row("r1")).toEqual([{ status: "skipped", skip_reason: "plugin removed" }]);
  expect((await admin.get(`${s.path}/connections`)).body.connections).toEqual([]);
  await running.sync();
});

test("B287 a stopped plugin leaves the site's tag working for everything else", async () => {
  const admin = (await h.workspace({})).users.owner!;
  expect((await add(admin, ACME, ["send", "script"])).status).toBe(201);
  const s = await shop(
    h,
    {
      destinations: {
        acme: {
          module: "olanva-acme:acme",
          connection: "acme",
          settings: { siteId: "s1" },
          purposes: ["analytics"],
          events: { "*": { path: "browser" } },
        },
      },
    },
    { acme: { module: "olanva-acme:acme", secrets: { apiKey: "k-1" } } },
  );
  expect((await s.publish()).status).toBe(200);
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], s.ws, "web3");
  const sdk = async () => createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`);
  expect(await (await sdk()).text()).toContain("the acme browser part");
  const real = catalogue["olanva-acme:acme"]!;
  catalogue["olanva-acme:acme"] = {
    ...real,
    get settings(): never {
      throw new Error("olanva-acme is starting again");
    },
  };
  const page = await sdk();
  expect(page.status).toBe(200);
  expect(await page.text()).not.toContain('"siteId"');
  catalogue["olanva-acme:acme"] = real;
});

test("B287 what one plugin breaks as it sends is undone alone, and other destinations still get theirs", async () => {
  // Its answer can't be kept by Postgres, and its record has no name.
  const breaker = pack({
    "package.json": packageOf("olanva-breaker", "1.0.0", {
      kit: ">=0.1.0",
      modules: [{ kind: "destination", name: "breaker", title: "Breaker", hosts: [], purposes: ["analytics"] }],
    }),
    "index.js": `import { z } from "zod";
export const olanva = { destinations: [{ name: "breaker", title: "Breaker", category: "other", settings: z.object({}), secrets: [], defaultPath: "server", map: (e) => ({ ...e, nul: "a\\u0000b" }), validate: () => [], maxEventAgeMs: 86400000,
  app: { account: async () => "a", write: () => { throw new Error("no record"); }, only: (p) => p }, server: { batchSize: 10, send: async (p) => p.map(() => ({ ok: true, response: "x\\u0000y" })) } }] };`,
  });
  const s = await shop(
    h,
    {
      destinations: {
        breaker: {
          module: "olanva-breaker:breaker",
          settings: {},
          purposes: ["analytics"],
          events: { "*": { path: "server" } },
        },
        bolt: {
          module: "olanva-bolt:bolt",
          settings: {},
          purposes: ["analytics"],
          events: { "*": { path: "server" } },
        },
      },
    },
    {},
    tools,
  );
  const admin = s.users.owner!;
  expect((await add(admin, breaker)).status).toBe(201);
  expect((await add(admin, bolt("2.0.0"))).status).toBe(201);
  expect((await s.publish()).status).toBe(200);
  await s.collect([
    { type: "track", event: "Order Completed", messageId: "z1", anonymousId: "a-1", context: consent("analytics") },
  ]);
  while ((await deliverDue(await s.deps())) > 0);
  const rows = (
    await asSystem(h.t.db, (tx) =>
      tx.execute<{ destination: string; status: string }>(
        sql`select destination, status from deliveries where workspace_id = ${s.ws} and event_id = 'z1' order by destination`,
      ),
    )
  ).rows;
  expect(rows).toEqual([
    { destination: "bolt", status: "sent" },
    { destination: "breaker", status: "retrying" },
  ]);
  expect(sent.filter((x) => (x as { event: string }).event === "z1")).toHaveLength(1);
});

test("B359 a plugin's tool may be named as a built-in is, or as another plugin's, and each keeps to its own", async () => {
  const admin = (await h.workspace({})).users.owner!;
  const like = (pkg: string) =>
    pack({
      "package.json": packageOf(pkg, "1.0.0", {
        kit: ">=0.1.0",
        modules: [
          {
            kind: "destination",
            name: "meta",
            title: "Meta",
            hosts: ["api.meta.example"],
            purposes: ["marketing"],
            browser: "browser/meta.js",
          },
        ],
      }),
      "index.js": `import { z } from "zod";
export const olanva = { destinations: [{
  name: "meta", title: "Meta", category: "ads", settings: z.object({}), secrets: [],
  defaultPath: "browser", browser: true, map: (e) => e, validate: () => [], maxEventAgeMs: 86400000,
}] };`,
      "browser/meta.js": `(globalThis.__ol_parts ??= {})["meta"] = { by: "${pkg}", send() {} };`,
    });
  for (const pkg of ["olanva-one", "olanva-two"])
    expect((await add(admin, like(pkg), ["send", "script"])).body).toMatchObject({ plugin: { package: pkg } });
  const metas = (await admin.get("/api/v1/catalogue")).body.modules.filter(
    (m: { title: string }) => m.title === "Meta",
  );
  expect(metas.map((m: any) => [m.name, m.plugin?.package ?? null])).toEqual([
    ["meta", null],
    ["olanva-one:meta", "olanva-one"],
    ["olanva-two:meta", "olanva-two"],
  ]);

  const to = (module: string) => ({
    module,
    settings: {},
    purposes: ["marketing"],
    events: { "*": { path: "browser" } },
  });
  const ours = { ...to("meta"), settings: { pixelId: "1234567890" }, connection: "meta" };
  const s = await shop(
    h,
    { destinations: { meta: ours, one: to("olanva-one:meta"), two: to("olanva-two:meta") } },
    { meta: { module: "meta", secrets: { accessToken: "t" } } },
    tools,
  );
  expect((await s.publish()).body).toMatchObject({ version: expect.any(Number) });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], s.ws, "web");
  const js = await (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  // Their scripts on a page that has ours already, in the order the tag has them.
  const scripts = js.match(/\(\(\)=>\{const p=globalThis\.__ol_parts[\s\S]*?\}\}\)\(\);/g)!;
  const parts: Record<string, { by: string }> = { meta: { by: "Olanva" } };
  runInNewContext(scripts.join("\n"), { __ol_parts: parts });
  expect(Object.entries(parts).map(([k, v]) => [k, v.by])).toEqual(
    expect.arrayContaining([
      ["meta", "Olanva"],
      ["olanva-one:meta", "olanva-one"],
      ["olanva-two:meta", "olanva-two"],
    ]),
  );

  // One going takes nothing of the others'.
  expect((await s.publish({ destinations: { meta: ours, two: to("olanva-two:meta") } })).status).toBe(200);
  expect((await admin.del("/api/v1/plugins?package=olanva-one")).status).toBe(200);
  await running.sync();
  expect([!!catalogue["meta"], !!catalogue["olanva-one:meta"], !!catalogue["olanva-two:meta"]]).toEqual([
    true,
    false,
    true,
  ]);
});
