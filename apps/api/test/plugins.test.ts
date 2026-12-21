import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { asSystem } from "@fluxwren/db";
import { browserParts, catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { loadPlugins } from "@fluxwren/plugins";
import { seedSource } from "@fluxwren/testkit";
import { deliverDue } from "@fluxwren/worker";
import { harness } from "./harness.js";
import { consent, shop } from "./shop.js";

vi.setConfig({ testTimeout: 30_000 });

const INTEGRITY = "sha512-AcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcme==";
const manifest = { modules: [{ kind: "destination", name: "acme", title: "Acme Analytics", hosts: ["api.acme.example", "cdn.acme.example"], purposes: ["analytics"], browser: "browser/acme.js" }] };

// npm's registry as it answers for one version of a package: its package.json and dist.
const registry: typeof fetch = async (input) => {
  const url = String(input);
  if (url === "https://registry.npmjs.org/fluxwren-acme/1.0.0" || url === "https://registry.npmjs.org/fluxwren-acme/latest") return Response.json({ name: "fluxwren-acme", version: "1.0.0", dist: { integrity: INTEGRITY }, fluxwren: manifest });
  if (url === "https://registry.npmjs.org/left-pad/1.3.0") return Response.json({ name: "left-pad", version: "1.3.0", dist: { integrity: "sha512-x" } });
  return Response.json({ error: "Not found" }, { status: 404 });
};

let h: Awaited<ReturnType<typeof harness>>;
let dir: string;
beforeAll(async () => {
  h = await harness(() => new Date(), registry);
  // Under node_modules, so the plugin's own import of zod resolves as it would in a real install.
  await mkdir("node_modules/.cache", { recursive: true });
  dir = await mkdtemp(join("node_modules/.cache", "plugins-"));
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
const npm = async () => {
  throw new Error("npm install ran, but the pinned version was already there");
};
const reload = async () => {
  delete catalogue["acme"];
  browserParts.delete("acme");
  return loadPlugins(h.t.db, { dir, install: npm });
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
  expect((await admin.post("/api/v1/plugins", { package: "fluxwren-acme", version: "1.0.0", integrity: INTEGRITY })).status).toBe(201);
  expect((await admin.get("/api/v1/plugins")).body.plugins).toEqual([expect.objectContaining({ package: "fluxwren-acme", version: "1.0.0", browser: false, status: "restart" })]);

  // At start the plugin loads, server only.
  await installed(INTEGRITY);
  expect(await reload()).toEqual([{ package: "fluxwren-acme", version: "1.0.0", browser: false, status: "loaded" }]);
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

  // The admin enables the browser part, and the next start puts it on the site.
  expect((await mia.patch("/api/v1/plugins", { package: "fluxwren-acme", browser: true })).status).toBe(403);
  expect((await admin.patch("/api/v1/plugins", { package: "fluxwren-acme", browser: true })).status).toBe(200);
  await reload();
  expect(await sdk()).toContain("the acme browser part");

  // Removing it is refused while a workspace uses it.
  expect((await admin.del("/api/v1/plugins?package=fluxwren-acme")).body.error.message).toMatch(/uses Acme Analytics/);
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
  const [loaded] = await reload();
  expect(loaded).toMatchObject({ package: "fluxwren-acme", status: "refused", reason: "its integrity hash differs from the one pinned at install" });
  expect(catalogue["acme"]).toBeUndefined();
  // Nor when npm cannot install it, and the process still starts.
  await rm(join(dir, "node_modules", ".package-lock.json"));
  expect((await reload())[0]).toMatchObject({ status: "refused", reason: expect.stringMatching(/^could not install: /) });
});

test("B129 a plugin's events go with its own settings and secret, and wait with the reason while it is not loaded", async () => {
  await installed(INTEGRITY);
  await reload();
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
  await reload();
  await s.collect([order("o2")]);
  await deliver();
  expect(await status("o2")).toEqual([{ status: "retrying", last_error: { message: "module acme is not loaded, see Plugins" } }]);

  // Loaded again at the next start, the held event goes.
  await installed(INTEGRITY);
  await reload();
  s.clock.now += 86_400_000;
  await deliver();
  expect(await status("o2")).toEqual([expect.objectContaining({ status: "sent" })]);
  expect(sent).toContainEqual({ event: "o2", siteId: "s2", apiKey: "k-456" });
});
