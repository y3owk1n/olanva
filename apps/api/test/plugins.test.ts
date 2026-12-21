import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { browserParts, catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { loadPlugins } from "@fluxwren/plugins";
import { seedSource } from "@fluxwren/testkit";
import { harness } from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

const INTEGRITY = "sha512-AcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcmeAcme==";
const manifest = { modules: [{ kind: "destination", name: "acme", title: "Acme Analytics", hosts: ["api.acme.example", "cdn.acme.example"], purposes: ["analytics"], browser: "browser/acme.js" }] };

// npm's registry as it answers for one version of a package: its package.json and dist.
const registry: typeof fetch = async (input) => {
  const url = String(input);
  if (url === "https://registry.npmjs.org/fluxwren-acme/1.0.0") return Response.json({ name: "fluxwren-acme", version: "1.0.0", dist: { integrity: INTEGRITY }, fluxwren: manifest });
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

// What npm leaves behind after installing the package: the package itself and its lockfile.
async function installed(integrity: string) {
  const root = join(dir, "node_modules", "fluxwren-acme");
  await mkdir(join(root, "browser"), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "fluxwren-acme", version: "1.0.0", type: "module", exports: "./index.js", fluxwren: manifest }));
  await writeFile(
    join(root, "index.js"),
    `import { z } from "zod";
export const fluxwren = { destinations: [{
  name: "acme", title: "Acme Analytics", category: "analytics", settings: z.object({ siteId: z.string() }), secrets: [],
  defaultPath: "browser", browser: true, map: (e) => e, validate: () => [], maxEventAgeMs: 86400000,
  server: { batchSize: 10, send: async (p) => p.map(() => ({ ok: true })) },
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
  expect((await admin.put(`${w.path}/draft`, { config: { v: 1, destinations: { acme: { module: "acme", settings: { siteId: "s1" }, purposes: ["analytics"] } } } })).status).toBe(200);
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

test("B201 a plugin whose installed package differs from the pinned integrity is not loaded", async () => {
  await installed("sha512-tampered");
  const [loaded] = await reload();
  expect(loaded).toMatchObject({ package: "fluxwren-acme", status: "refused", reason: "its integrity hash differs from the one pinned at install" });
  expect(catalogue["acme"]).toBeUndefined();
});
