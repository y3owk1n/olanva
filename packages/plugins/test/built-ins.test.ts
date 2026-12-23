import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { check, checkFixtures, kitMismatch, type Plugin } from "@olanva/plugin-kit";
import { catalogue } from "@olanva/destinations";
import { connectors } from "@olanva/sources";

const root = fileURLToPath(new URL("../../../integrations/", import.meta.url));

// Each built-in as a plugin is: its package.json and the olanva its entry exports.
async function builtIns() {
  return Promise.all(
    readdirSync(root).map(async (dir) => {
      const pj = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as { name: string; olanva: unknown };
      const { olanva } = (await import(pathToFileURL(join(root, dir, "dist/index.js")).href)) as { olanva: Plugin };
      return { name: pj.name, manifest: pj.olanva, plugin: olanva };
    }),
  );
}

test("B39 B238 every built-in integration is a package with a plugin's manifest and passes the plugin contract check", async () => {
  const all = await builtIns();
  expect(all.length).toBeGreaterThan(0);
  for (const b of all) {
    const { manifest, problems } = check(b.manifest, b.plugin);
    expect(problems, b.name).toEqual([]);
    expect(kitMismatch(manifest.kit), b.name).toBeUndefined();
    // B39: each maps its fixtures to the exact payloads expected.
    expect(await checkFixtures(b.plugin), b.name).toEqual([]);
    // And it is what the catalogue runs.
    for (const d of b.plugin.destinations ?? []) expect(catalogue[d.name], d.name).toBe(d);
    for (const s of b.plugin.sources ?? []) expect(connectors[s.name], s.name).toBe(s);
  }
});

test("B357 each built-in's page says what its code does now", () => {
  const { status, stdout } = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("../../../scripts/readmes.mjs", import.meta.url)), "--check"],
    { encoding: "utf8" },
  );
  expect([status, stdout]).toEqual([0, ""]);
});
