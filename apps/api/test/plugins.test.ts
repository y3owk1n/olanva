import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { asSystem, plugins } from "@fluxwren/db";
import { browserParts, catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { applyBlocks, PluginIndex, Plugins } from "@fluxwren/plugins";
import { seedSource } from "@fluxwren/testkit";
import { deliverDue } from "@fluxwren/worker";
import { harness } from "./harness.js";
import { consent, shop } from "./shop.js";

vi.setConfig({ testTimeout: 30_000 });

const INTEGRITY = "sha512-AcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcme==";
const manifest = { kit: ">=0.1.0", modules: [{ kind: "destination", name: "acme", title: "Acme Analytics", hosts: ["api.acme.example", "cdn.acme.example"], purposes: ["analytics"], browser: "browser/acme.js" }] };

const BOLT = { "1.0.0": "sha512-Bolt100Bolt100Bolt100Bolt100Bolt100Bolt100Bolt100Bolt100Bolt100Bolt100Bolt100Bolt100Bo==", "1.1.0": "sha512-Bolt110Bolt110Bolt110Bolt110Bolt110Bolt110Bolt110Bolt110Bolt110Bolt110Bolt110Bolt110Bo==" };
const boltManifest = { kit: ">=0.1.0", modules: [{ kind: "destination", name: "bolt", title: "Bolt", hosts: ["api.bolt.example"], purposes: ["analytics"], browser: "part.js" }] };

// npm's registry as it answers for one version of a package: its package.json and dist.
const registry: typeof fetch = async (input) => {
  const url = String(input);
  const bolt = url.match(/^https:\/\/registry\.npmjs\.org\/fluxwren-bolt\/(1\.[01]\.0)$/)?.[1] as keyof typeof BOLT | undefined;
  if (bolt) return Response.json({ name: "fluxwren-bolt", version: bolt, dist: { integrity: BOLT[bolt] }, fluxwren: boltManifest });
  if (url === "https://registry.npmjs.org/fluxwren-acme/1.0.0" || url === "https://registry.npmjs.org/fluxwren-acme/latest") return Response.json({ name: "fluxwren-acme", version: "1.0.0", dist: { integrity: INTEGRITY }, fluxwren: manifest });
  const plain = { kind: "destination", name: "plain", title: "Plain", hosts: [], purposes: ["analytics"] };
  if (url === "https://registry.npmjs.org/fluxwren-unranged/1.0.0") return Response.json({ name: "fluxwren-unranged", version: "1.0.0", dist: { integrity: INTEGRITY }, fluxwren: { modules: [plain] } });
  if (url === "https://registry.npmjs.org/fluxwren-future/1.0.0") return Response.json({ name: "fluxwren-future", version: "1.0.0", dist: { integrity: INTEGRITY }, fluxwren: { kit: "^99.0.0", modules: [plain] } });
  if (url === "https://registry.npmjs.org/fluxwren-newer/1.0.0") return Response.json({ name: "fluxwren-newer", version: "1.0.0", dist: { integrity: INTEGRITY }, fluxwren: { kit: ">=0.1.0", sandbox: "strict", modules: [{ ...plain, icon: "plain.svg" }] } });
  if (url === "https://registry.npmjs.org/fluxwren-pinned/1.0.0") return Response.json({ name: "fluxwren-pinned", version: "1.0.0", dist: { integrity: PINNED }, fluxwren: { kit: ">=0.1.0", modules: [{ ...plain, name: "pinned", title: "Pinned" }] } });
  if (url === "https://registry.npmjs.org/left-pad/1.3.0") return Response.json({ name: "left-pad", version: "1.3.0", dist: { integrity: "sha512-x" } });
  return Response.json({ error: "Not found" }, { status: 404 });
};

const PINNED = "sha512-PinnedPinnedPinnedPinnedPinnedPinnedPinnedPinnedPinnedPinnedPinnedPinnedPinnedPinnedPi==";
// npm resolving a package's tree as the registry has it at install: the package, and for
// fluxwren-pinned, the zod it depends on.
const integrities: Record<string, string> = { "fluxwren-acme": INTEGRITY, "fluxwren-pinned": PINNED, ...Object.fromEntries(Object.entries(BOLT).map(([v, i]) => [`fluxwren-bolt@${v}`, i])) };
const resolveTree = async (at: string) => {
  const [pkg, version] = Object.entries(JSON.parse(await readFile(join(at, "package.json"), "utf8")).dependencies as Record<string, string>)[0]!;
  const packages: Record<string, { version: string; integrity: string }> = { [`node_modules/${pkg}`]: { version, integrity: integrities[pkg] ?? integrities[`${pkg}@${version}`]! } };
  if (pkg === "fluxwren-pinned") packages["node_modules/zod"] = { version: "4.6.7", integrity: "sha512-zod467" };
  await writeFile(join(at, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
};

let h: Awaited<ReturnType<typeof harness>>;
// The plugin index the api reads (D37), a file this test writes.
let indexFile: string;
let index: PluginIndex;
let dir: string;
// The api's own plugins, kept in step as a running process keeps them.
let running: Plugins;
beforeAll(async () => {
  // Under node_modules, so the plugin's own import of zod resolves as it would in a real install.
  await mkdir("node_modules/.cache", { recursive: true });
  dir = await mkdtemp(join("node_modules/.cache", "plugins-"));
  indexFile = join(dir, "index.json");
  index = new PluginIndex(indexFile);
  h = await harness(() => new Date(), registry, (db) => (running = new Plugins(db, { dir, install: npm, resolve: resolveTree, retryMs: 0 })), index);
});
afterAll(async () => {
  await h.close();
  await rm(dir, { recursive: true, force: true });
});

// What the plugin sent, by the settings and secret it was given.
const sent: unknown[] = [];
(globalThis as { acmeSent?: unknown[] }).acmeSent = sent;

// What npm leaves behind after installing the package: the package, its own copy of zod, and the lockfile.
async function installed(integrity: string) {
  const root = join(dir, "node_modules", "fluxwren-acme");
  await mkdir(join(root, "browser"), { recursive: true });
  await cp(dirname(fileURLToPath(import.meta.resolve("zod"))), join(dir, "node_modules", "zod"), { recursive: true, dereference: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "fluxwren-acme", version: "1.0.0", type: "module", exports: "./index.js", fluxwren: manifest }));
  await writeFile(
    join(root, "index.js"),
    `import { z } from "zod";
export const fluxwren = { destinations: [{
  name: "acme", title: "Acme Analytics", category: "analytics", settings: z.object({ siteId: z.string(), apiKey: z.string() }), secrets: ["apiKey"],
  defaultPath: "browser", browser: true, map: (e) => e, validate: () => [], maxEventAgeMs: 86400000,
  server: { batchSize: 10, send: async (p, s) => p.map((e) => (globalThis.acmeSent.push({ event: e.messageId, siteId: s.siteId, apiKey: s.apiKey }), { ok: true })) },
}] };`,
  );
  await writeFile(join(root, "browser", "acme.js"), "/* the acme browser part */\n");
  await writeFile(join(dir, "node_modules", ".package-lock.json"), JSON.stringify({ packages: { "node_modules/fluxwren-acme": { version: "1.0.0", integrity } } }));
}
// npm here never installs. A test can hold it, to see what the page says meanwhile.
let gate: Promise<void> = Promise.resolve();
const npm = async () => {
  await gate;
  throw new Error("npm install ran, but the pinned version was already there");
};
// A process starting afresh, with nothing loaded yet.
const start = async () => {
  delete catalogue["acme"];
  browserParts.delete("acme");
  return new Plugins(h.t.db, { dir, install: npm }).sync();
};

test("B201 installing a plugin shows the hosts it calls and the purposes it needs, and its browser part stays off the site until an admin enables it", async () => {
  const w = await h.workspace({ mia: { role: "owner" } });
  const admin = w.users.owner!;
  const mia = w.users.mia!;

  // Only an instance admin manages plugins.
  expect((await mia.post("/api/v1/plugins/inspect", { package: "fluxwren-acme", version: "1.0.0" })).status).toBe(403);
  const seen = await admin.post("/api/v1/plugins/inspect", { package: "fluxwren-acme", version: "1.0.0" });
  expect(seen.status).toBe(200);
  expect(seen.body.plugin.manifest.modules[0]).toMatchObject({ hosts: ["api.acme.example", "cdn.acme.example"], purposes: ["analytics"], browser: "browser/acme.js" });
  // A package that declares no modules is not a plugin.
  expect((await admin.post("/api/v1/plugins/inspect", { package: "left-pad", version: "1.3.0" })).body.error.message).toMatch(/not a Fluxwren plugin/);
  // What is pinned is what the admin was shown.
  expect((await admin.post("/api/v1/plugins", { package: "fluxwren-acme", version: "1.0.0", integrity: "sha512-other" })).status).toBe(409);
  let release = () => {};
  gate = new Promise((r) => (release = r));
  expect((await admin.post("/api/v1/plugins", { package: "fluxwren-acme", version: "1.0.0", integrity: INTEGRITY })).status).toBe(201);
  // B235: loading while npm works, with no restart asked for.
  expect((await admin.get("/api/v1/plugins")).body.plugins).toEqual([expect.objectContaining({ package: "fluxwren-acme", version: "1.0.0", browser: false, status: "loading" })]);

  // The plugin loads, server only.
  await installed(INTEGRITY);
  release();
  await running.sync();
  expect(await running.sync()).toEqual([{ package: "fluxwren-acme", version: "1.0.0", browser: false, status: "loaded" }]);
  expect(catalogue["acme"]).toMatchObject({ defaultPath: "server", purposes: ["analytics"] });
  expect(catalogue["acme"]).not.toHaveProperty("browser");

  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const acme = { module: "acme", settings: { siteId: "s1" }, purposes: ["analytics"] };
  // The plugin's own schema says which secret it needs.
  expect((await admin.put(`${w.path}/draft`, { config: { v: 1, destinations: { acme } } })).status).toBe(200);
  expect((await admin.post(`${w.path}/publish`)).body.error.issues).toContainEqual({ path: "destinations.acme.connection", message: "Acme Analytics needs a connection with apiKey" });
  expect((await admin.put(`${w.path}/connections/acme`, { module: "acme", secrets: { apiKey: "k-123" } })).status).toBe(200);
  expect((await admin.put(`${w.path}/draft`, { config: { v: 1, destinations: { acme: { ...acme, connection: "acme" } } } })).status).toBe(200);
  expect((await admin.post(`${w.path}/publish`)).status).toBe(200);
  const sdk = async () => (await createIngest(h.t.db).request(`/v1/sdk.js?k=${web.writeKey}`)).text();
  expect(await sdk()).not.toContain("the acme browser part");

  // The admin enables the browser part, and it reaches the site.
  expect((await mia.patch("/api/v1/plugins", { package: "fluxwren-acme", browser: true })).status).toBe(403);
  expect((await admin.patch("/api/v1/plugins", { package: "fluxwren-acme", browser: true })).status).toBe(200);
  await running.sync();
  expect(await sdk()).toContain("the acme browser part");

  // Removing it is refused while a workspace uses it.
  expect((await admin.del("/api/v1/plugins?package=fluxwren-acme")).body.error.message).toMatch(/still uses fluxwren-acme/);
  expect((await admin.put(`${w.path}/draft`, { config: { v: 1, destinations: {} } })).status).toBe(200);
  expect((await admin.post(`${w.path}/publish`)).status).toBeLessThan(300);
});

test("B228 a plugin looked up by name alone shows its latest version, and that version is what installs", async () => {
  const w = await h.workspace({});
  const admin = w.users.owner!;
  const seen = await admin.post("/api/v1/plugins/inspect", { package: "fluxwren-acme", version: "" });
  expect(seen.status).toBe(200);
  expect(seen.body.plugin).toMatchObject({ package: "fluxwren-acme", version: "1.0.0" });
  expect((await admin.post("/api/v1/plugins/inspect", { package: "fluxwren-nothing" })).body.error.message).toBe("npm has no package named fluxwren-nothing");
  const installed = await admin.post("/api/v1/plugins", { package: "fluxwren-acme", version: seen.body.plugin.version, integrity: seen.body.plugin.integrity });
  expect(installed.status).toBe(201);
  expect((await admin.get("/api/v1/plugins")).body.plugins[0]).toMatchObject({ package: "fluxwren-acme", version: "1.0.0" });
});

test("B201 a plugin whose installed package differs from the pinned integrity is not loaded", async () => {
  await installed("sha512-tampered");
  const [loaded] = await start();
  expect(loaded).toMatchObject({ package: "fluxwren-acme", status: "refused", reason: "its integrity hash differs from the one pinned at install" });
  expect(catalogue["acme"]).toBeUndefined();
  // Nor when npm cannot install it, and the process still starts.
  await rm(join(dir, "node_modules", ".package-lock.json"));
  expect((await start())[0]).toMatchObject({ status: "refused", reason: expect.stringMatching(/^could not install: /) });
});

test("B129 a plugin's events go with its own settings and secret, and wait with the reason while it is not loaded", async () => {
  await installed(INTEGRITY);
  await start();
  const s = await shop(h, { destinations: { acme: { module: "acme", connection: "acme", settings: { siteId: "s2" }, purposes: ["analytics"], events: { "Order Completed": { path: "server" } } } } }, { acme: { module: "acme", secrets: { apiKey: "k-456" } } });
  expect((await s.publish()).status).toBe(200);
  const deliver = async () => {
    while ((await deliverDue(await s.deps())) > 0);
  };
  const order = (id: string) => ({ type: "track", event: "Order Completed", messageId: id, anonymousId: "a-1", context: consent("analytics") });
  const status = async (id: string) =>
    (await asSystem(h.t.db, (tx) => tx.execute<{ status: string; last_error: { message: string } | null }>(sql`select status, last_error from deliveries where workspace_id = ${s.ws} and event_id = ${id}`))).rows;

  await s.collect([order("o1")]);
  await deliver();
  expect(sent).toContainEqual({ event: "o1", siteId: "s2", apiKey: "k-456" });

  // The plugin fails to load: its event is routed and held, never lost.
  await installed("sha512-tampered");
  await start();
  await s.collect([order("o2")]);
  await deliver();
  expect(await status("o2")).toEqual([{ status: "retrying", last_error: { message: "module acme is not loaded, see Tools" } }]);

  // Loaded again, the held event goes.
  await installed(INTEGRITY);
  await start();
  s.clock.now += 86_400_000;
  await deliver();
  expect(await status("o2")).toEqual([expect.objectContaining({ status: "sent" })]);
  expect(sent).toContainEqual({ event: "o2", siteId: "s2", apiKey: "k-456" });
  expect((await s.publish({ destinations: {} })).status).toBe(200);
});

// A version of fluxwren-bolt as npm leaves it in its own directory. Each version marks what it sends.
async function bolt(version: keyof typeof BOLT) {
  const own = join(dir, "versions", `fluxwren-bolt@${version}`);
  const root = join(own, "node_modules", "fluxwren-bolt");
  await mkdir(root, { recursive: true });
  await cp(dirname(fileURLToPath(import.meta.resolve("zod"))), join(own, "node_modules", "zod"), { recursive: true, dereference: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "fluxwren-bolt", version, type: "module", exports: "./index.js", fluxwren: boltManifest }));
  await writeFile(
    join(root, "index.js"),
    `import { z } from "zod";
export const fluxwren = { destinations: [{
  name: "bolt", title: "Bolt", category: "analytics", settings: z.object({}), secrets: [],
  defaultPath: "server", browser: true, map: (e) => e, validate: () => [], maxEventAgeMs: 86400000,
  server: { batchSize: 10, send: async (p) => p.map((e) => (globalThis.acmeSent.push({ event: e.messageId, bolt: "${version}" }), { ok: true })) },
}] };`,
  );
  await writeFile(join(root, "part.js"), `/* bolt ${version} part */\n`);
  await writeFile(join(own, "node_modules", ".package-lock.json"), JSON.stringify({ packages: { "node_modules/fluxwren-bolt": { version, integrity: BOLT[version] } } }));
}

test("B235 a plugin installs, upgrades, reaches the site and is removed while the process runs", async () => {
  await bolt("1.0.0");
  await bolt("1.1.0");
  const s = await shop(h, { destinations: { bolt: { module: "bolt", settings: {}, purposes: ["analytics"], events: { "Order Completed": { path: "server" } } } } }, {});
  const admin = s.users.owner!;
  const install = async (version: string) => {
    const seen = (await admin.post("/api/v1/plugins/inspect", { package: "fluxwren-bolt", version })).body.plugin;
    expect((await admin.post("/api/v1/plugins", { package: "fluxwren-bolt", version, integrity: seen.integrity })).status).toBe(201);
    await running.sync();
  };
  const listed = async () => (await admin.get("/api/v1/plugins")).body.plugins.find((p: { package: string }) => p.package === "fluxwren-bolt");
  const deliver = async () => {
    while ((await deliverDue(await s.deps())) > 0);
  };
  const order = (id: string) => ({ type: "track", event: "Order Completed", messageId: id, anonymousId: "a-1", context: consent("analytics") });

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
  expect((await admin.patch("/api/v1/plugins", { package: "fluxwren-bolt", browser: true })).status).toBe(200);
  await running.sync();
  expect((await s.publish({ destinations: { bolt: { module: "bolt", settings: {}, purposes: ["analytics"], events: { "*": { path: "browser" } } } } })).status).toBe(200);
  expect(await sdk()).toContain("bolt 1.1.0 part");

  // Removed once no workspace uses it, and gone from the catalogue.
  expect((await s.publish({ destinations: {} })).status).toBe(200);
  expect((await admin.del("/api/v1/plugins?package=fluxwren-bolt")).status).toBe(200);
  await running.sync();
  expect(catalogue["bolt"]).toBeUndefined();
  expect(browserParts.has("bolt")).toBe(false);
  expect(await listed()).toBeUndefined();
});

test("B236 a plugin names the kit versions it works with, and one outside them neither installs nor loads", async () => {
  const admin = (await h.workspace({})).users.owner!;
  const look = async (pkg: string) => admin.post("/api/v1/plugins/inspect", { package: pkg, version: "1.0.0" });
  expect((await look("fluxwren-unranged")).body.error.message).toMatch(/names no plugin kit versions/);
  expect((await look("fluxwren-future")).body.error.message).toMatch(/can't run here: it works with plugin kit \^99\.0\.0/);
  // Fields this Fluxwren doesn't know are left out, not refused.
  const newer = await look("fluxwren-newer");
  expect(newer.status).toBe(200);
  expect(newer.body.plugin.manifest).toEqual({ kit: ">=0.1.0", modules: [{ kind: "destination", name: "plain", title: "Plain", hosts: [], purposes: ["analytics"] }] });

  // Installed before an upgrade left it outside its range: it stops loading and says why.
  const row = { package: "fluxwren-future", version: "1.0.0", integrity: INTEGRITY, modules: { kit: "^99.0.0", modules: [{ kind: "destination", name: "future", title: "Future", hosts: [], purposes: ["analytics"] }] }, installedBy: "ops@example.com", installedAt: new Date() };
  await asSystem(h.t.db, (tx) => tx.insert(plugins).values(row));
  await running.sync();
  expect((await admin.get("/api/v1/plugins")).body.plugins).toContainEqual(expect.objectContaining({ package: "fluxwren-future", status: "refused", reason: expect.stringMatching(/plugin kit \^99\.0\.0/) }));
  expect(catalogue["future"]).toBeUndefined();
  await asSystem(h.t.db, (tx) => tx.delete(plugins).where(eq(plugins.package, "fluxwren-future")));
  await running.sync();
});

test("B237 every process installs the dependencies resolved at install, not only the same plugin version", async () => {
  const admin = (await h.workspace({})).users.owner!;
  const seen = (await admin.post("/api/v1/plugins/inspect", { package: "fluxwren-pinned", version: "1.0.0" })).body.plugin;
  expect((await admin.post("/api/v1/plugins", { package: "fluxwren-pinned", version: "1.0.0", integrity: seen.integrity })).status).toBe(201);

  // A process's npm, with the zod the registry would give it now, and the lockfile it was handed.
  const handed: unknown[] = [];
  const process = async (zod: string) => {
    const own = await mkdtemp(join("node_modules/.cache", "plugins-"));
    const install = async (at: string) => {
      handed.push(JSON.parse(await readFile(join(at, "package-lock.json"), "utf8")));
      const root = join(at, "node_modules", "fluxwren-pinned");
      await mkdir(root, { recursive: true });
      await cp(dirname(fileURLToPath(import.meta.resolve("zod"))), join(at, "node_modules", "zod"), { recursive: true, dereference: true });
      await writeFile(join(root, "package.json"), JSON.stringify({ name: "fluxwren-pinned", version: "1.0.0", type: "module", exports: "./index.js" }));
      await writeFile(join(root, "index.js"), `import { z } from "zod";\nexport const fluxwren = { destinations: [{ name: "pinned", title: "Pinned", category: "analytics", settings: z.object({}), secrets: [], defaultPath: "server", map: (e) => e, validate: () => [], maxEventAgeMs: 86400000, server: { batchSize: 1, send: async (p) => p.map(() => ({ ok: true })) } }] };`);
      const integrity = zod === "4.6.7" ? "sha512-zod467" : "sha512-zod400";
      await writeFile(join(at, "node_modules", ".package-lock.json"), JSON.stringify({ packages: { "node_modules/fluxwren-pinned": { version: "1.0.0", integrity: PINNED }, "node_modules/zod": { version: zod, integrity } } }));
    };
    delete catalogue["pinned"];
    const loaded = await new Plugins(h.t.db, { dir: own, install }).sync();
    await rm(own, { recursive: true, force: true });
    return loaded.find((l) => l.package === "fluxwren-pinned");
  };

  // The tree that installs elsewhere is the one resolved at install, down to zod.
  expect(await process("4.6.7")).toMatchObject({ status: "loaded" });
  expect(handed).toContainEqual(expect.objectContaining({ packages: expect.objectContaining({ "node_modules/zod": { version: "4.6.7", integrity: "sha512-zod467" } }) }));
  // A dependency that comes out differently is refused, with which one.
  expect(await process("4.0.0")).toMatchObject({ status: "refused", reason: "its dependency zod is 4.0.0, not the 4.6.7 pinned at install" });

  expect((await admin.del("/api/v1/plugins?package=fluxwren-pinned")).status).toBe(200);
  await running.sync();
});

const entry = (pkg: string, tier: string, more: object = {}) => ({
  package: pkg,
  title: pkg,
  description: `What ${pkg} does.`,
  owner: "Acme",
  repo: `https://github.com/acme/${pkg}`,
  tier,
  modules: [{ kind: "destination", name: pkg.replace("fluxwren-", ""), title: pkg.replace("fluxwren-", "").toUpperCase(), category: "messaging" }],
  ...more,
});
const writeIndex = async (...plugins: object[]) => {
  await writeFile(indexFile, JSON.stringify({ plugins }));
  await index.refresh();
};

test("B239 the index's plugins are listed with their tier, taken from the index only", async () => {
  const w = await h.workspace({ mia: { role: "marketer" } });
  await writeIndex(entry("fluxwren-listed", "community"), entry("fluxwren-checked", "verified"), entry("@fluxwren/meta", "built-in", { modules: [{ kind: "destination", name: "meta", title: "Meta", category: "ads" }] }));
  // An admin sees what isn't installed yet. Built-ins always are.
  const page = (await w.users.owner!.get("/api/v1/plugins")).body;
  expect(page.index.map((e: { package: string }) => e.package)).toEqual(["fluxwren-listed", "fluxwren-checked"]);
  // Anyone adding a destination sees them too, with the tier.
  const cat = (await w.users.mia!.get("/api/v1/catalogue")).body;
  expect(cat.listed).toContainEqual(expect.objectContaining({ package: "fluxwren-listed", name: "listed", title: "LISTED", tier: "community", owner: "Acme" }));
  expect(cat.listed).toContainEqual(expect.objectContaining({ package: "fluxwren-checked", tier: "verified" }));
  expect(cat.modules.find((m: { name: string }) => m.name === "meta").plugin).toBeNull();
  // A package's own claim to a tier counts for nothing.
  await writeIndex();
  expect((await w.users.mia!.get("/api/v1/catalogue")).body.listed).toEqual([]);
});

test("B240 a version the index blocks cannot be installed, and an installed one stops with the reason, until the index lifts it", async () => {
  const admin = (await h.workspace({})).users.owner!;
  await writeIndex(entry("fluxwren-acme", "community", { blocked: [{ versions: "<1.1.0", reason: "It sent card numbers to its own server." }] }));
  const looked = await admin.post("/api/v1/plugins/inspect", { package: "fluxwren-acme", version: "1.0.0" });
  expect(looked.status).toBe(409);
  expect(looked.body.error.message).toBe("The plugin index blocks fluxwren-acme@1.0.0: It sent card numbers to its own server.");

  // Installed before the block: every process stops it and says why.
  const row = { package: "fluxwren-unsafe", version: "1.0.0", integrity: INTEGRITY, modules: { kit: ">=0.1.0", modules: [{ kind: "destination", name: "unsafe", title: "Unsafe", hosts: [], purposes: [] }] }, installedBy: "ops@example.com", installedAt: new Date() };
  await asSystem(h.t.db, (tx) => tx.insert(plugins).values(row));
  await writeIndex(entry("fluxwren-unsafe", "community", { blocked: [{ versions: "1.0.0", reason: "It crashes the worker." }] }));
  await applyBlocks(h.t.db, index);
  await running.sync();
  const listed = async () => (await admin.get("/api/v1/plugins")).body.plugins.find((p: { package: string }) => p.package === "fluxwren-unsafe");
  expect(await listed()).toMatchObject({ status: "refused", reason: "The plugin index blocks this version: It crashes the worker.", blocked: "It crashes the worker." });
  expect(catalogue["unsafe"]).toBeUndefined();

  // An index that can't be read changes nothing.
  await rm(indexFile);
  await expect(index.refresh()).rejects.toThrow();
  await applyBlocks(h.t.db, index);
  expect(await listed()).toMatchObject({ blocked: "It crashes the worker." });

  // Lifted, it is no longer blocked.
  await writeIndex(entry("fluxwren-unsafe", "community"));
  await applyBlocks(h.t.db, index);
  expect(await listed()).toMatchObject({ blocked: null });
  await asSystem(h.t.db, (tx) => tx.delete(plugins).where(eq(plugins.package, "fluxwren-unsafe")));
  await running.sync();
});

test("B245 an admin chooses which workspaces may use a plugin, and nothing sets it up in the others", async () => {
  await installed(INTEGRITY);
  await start();
  const secret = { module: "acme", secrets: { apiKey: "k-1" } };
  const acme = { module: "acme", connection: "acme", settings: { siteId: "s4" }, purposes: ["analytics"], events: { "Order Completed": { path: "server" } } };
  const uses = await shop(h, { destinations: { acme } }, { acme: secret });
  const other = await h.workspace({ mia: { role: "marketer" } });
  const admin = uses.users.owner!;
  expect((await uses.publish()).status).toBe(200);
  const choose = (who: typeof admin, workspaces: string[] | null) => who.put("/api/v1/plugins/workspaces", { package: "fluxwren-acme", workspaces });

  expect((await choose(other.users.mia!, null)).status).toBe(403);
  // Not taken from a workspace that uses it.
  expect((await choose(admin, [other.ws])).body.error.message).toMatch(/still uses it/);
  expect((await choose(admin, [uses.ws])).status).toBe(200);

  const seen = async () => (await other.users.mia!.get("/api/v1/catalogue")).body.modules.find((m: { name: string }) => m.name === "acme").plugin;
  expect(await seen()).toMatchObject({ workspaces: [] });
  const refused = "Acme Analytics is not turned on for this workspace. An admin turns it on under Tools";
  expect((await other.users.mia!.put(`${other.path}/connections/acme`, secret)).body.error.message).toBe(refused);
  expect((await other.users.owner!.put(`${other.path}/draft`, { config: { v: 1, destinations: { acme } } })).status).toBe(200);
  expect((await other.users.owner!.post(`${other.path}/publish`)).body.error.issues).toContainEqual({ path: "destinations.acme.module", message: refused });
  expect((await other.users.owner!.put(`${other.path}/draft`, { config: { v: 1, destinations: {} } })).status).toBe(200);

  // Nor does a rollback bring it back once it is taken away.
  expect((await uses.publish({ destinations: {} })).status).toBe(200);
  expect((await choose(admin, [])).status).toBe(200);
  expect((await admin.post(`${uses.path}/rollback`, { version: 1, reason: "back" })).body.error.message).toContain(refused);

  // Every workspace again.
  expect((await choose(admin, null)).status).toBe(200);
  expect(await seen()).toMatchObject({ workspaces: null });
  expect((await other.users.mia!.put(`${other.path}/connections/acme`, secret)).status).toBe(200);
  // Left with nothing saved, as the next test counts what is.
  expect((await other.users.mia!.del(`${other.path}/connections/acme`)).status).toBe(204);
});

test("B241 B242 a stopped plugin's destination says so and holds nothing else up, and removing the plugin ends what waits and deletes its keys", async () => {
  await installed(INTEGRITY);
  await start();
  const acme = { module: "acme", connection: "acme", settings: { siteId: "s3" }, purposes: ["analytics"], events: { "Order Completed": { path: "server" } } };
  const s = await shop(h, { destinations: { acme } }, { acme: { module: "acme", secrets: { apiKey: "k-789" } } });
  expect((await s.publish()).status).toBe(200);
  const deliver = async () => {
    while ((await deliverDue(await s.deps())) > 0);
  };
  const row = async (id: string) =>
    (await asSystem(h.t.db, (tx) => tx.execute<{ status: string; skip_reason: string | null }>(sql`select status, skip_reason from deliveries where workspace_id = ${s.ws} and event_id = ${id}`))).rows;
  const order = (id: string) => ({ type: "track", event: "Order Completed", messageId: id, anonymousId: "a-1", context: consent("analytics") });

  // Stopped: named as such, its event waits, and another change still publishes.
  await installed("sha512-tampered");
  await start();
  expect((await s.users.owner!.get("/api/v1/catalogue")).body.stopped).toContainEqual({ name: "acme", title: "Acme Analytics", package: "fluxwren-acme" });
  await s.collect([order("r1")]);
  await deliver();
  expect(await row("r1")).toEqual([{ status: "retrying", skip_reason: null }]);
  expect((await s.publish({ destinations: { acme }, plan: { "Order Completed": {} } })).status).toBe(200);

  const admin = s.users.owner!;
  expect((await admin.del("/api/v1/plugins?package=fluxwren-acme")).status).toBe(409);
  // B243, B244: the overview says which tool stopped, and the tools page who to ask before removing it.
  const seen = (await admin.get("/api/v1/overview")).body.workspaces.find((w: { id: string }) => w.id === s.ws);
  expect(seen).toMatchObject({ events: 1, destinations: [{ name: "acme", title: "Acme Analytics", stopped: true }] });
  expect(seen.hours.at(-1)).toBe(1);
  expect((await admin.get("/api/v1/plugins")).body.plugins.find((p: { package: string }) => p.package === "fluxwren-acme").usedBy).toHaveLength(1);
  expect((await s.publish({ destinations: {} })).status).toBe(200);
  const removed = await admin.del("/api/v1/plugins?package=fluxwren-acme");
  expect(removed.body.message).toBe("Removed. 1 waiting event won't be sent.");
  expect(await row("r1")).toEqual([{ status: "skipped", skip_reason: "plugin removed" }]);
  expect((await admin.get(`${s.path}/connections`)).body.connections).toEqual([]);
  await running.sync();
});
