// Compiles the plugin index (D37) into dist/index.json, what FW_PLUGIN_INDEX serves. Built-ins
// come from each integrations/ package's manifest. Every other plugin is one file in plugins/.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pluginIndexSchema } from "@fluxwren/plugin-kit";

const REPO = "https://github.com/y3owk1n/fluxwren/tree/main/integrations";
const here = import.meta.dirname;
const json = async (path) => JSON.parse(await readFile(path, "utf8"));

const builtIns = [];
for (const dir of (await readdir(join(here, "../integrations"))).sort()) {
  const pj = await json(join(here, "../integrations", dir, "package.json"));
  builtIns.push({
    package: pj.name,
    // One module is titled as it is. Several share the vendor name their description opens with.
    title: pj.fluxwren.modules.length > 1 && pj.description.includes(":") ? pj.description.split(":")[0] : pj.fluxwren.modules[0].title,
    description: pj.description,
    owner: "Fluxwren",
    repo: `${REPO}/${dir}`,
    tier: "built-in",
    modules: pj.fluxwren.modules.map(({ kind, name, title }) => ({ kind, name, title })),
  });
}

const listed = [];
for (const file of (await readdir(join(here, "plugins"))).filter((f) => f.endsWith(".json")).sort()) {
  const entry = await json(join(here, "plugins", file));
  // Only a package in this repo is built-in, and only Fluxwren publishes under @fluxwren.
  if (entry.tier === "built-in" || String(entry.package).startsWith("@fluxwren/")) throw new Error(`plugins/${file}: built-ins come from integrations/, not from a file here`);
  listed.push(entry);
}

const index = pluginIndexSchema.parse({ plugins: [...builtIns, ...listed] });
const seen = new Set();
for (const p of index.plugins) {
  if (seen.has(p.package)) throw new Error(`${p.package} is listed twice`);
  seen.add(p.package);
}
await mkdir(join(here, "dist"), { recursive: true });
await writeFile(join(here, "dist/index.json"), `${JSON.stringify(index, null, 2)}\n`);
console.log(`index: ${builtIns.length} built-in, ${listed.length} listed`);
