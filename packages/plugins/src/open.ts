// A plugin's modules, ready for the catalogue, with no more than an admin allowed.

import { posix } from "node:path";
import {
  type DestinationModule,
  type Manifest,
  type Permission,
  type Plugin,
  type SourceModule,
  check,
  manifestSchema,
  toolManifest,
  toolModule,
} from "@olanva/plugin-kit";
import { type Inspected, PluginError, entryOf, packageOf, readTool, toolId, unpacked } from "./file.js";
import { unseeing } from "./personal.js";
import { Box } from "./sealed/box.js";
import { remotePlugin } from "./sealed/remote.js";

// What opening a plugin needs to know: what it asks for, and what of that an admin turned on.
type Given = { package: string; kind: "file" | "tool"; modules: unknown; allowed: readonly Permission[] };

// What a loaded plugin put in the catalogue, so it can be taken out again.
export type Added = {
  destinations: Map<string, DestinationModule<any>>;
  sources: Map<string, SourceModule<any>>;
  parts: Map<string, Buffer>;
  box?: Box;
};

// A plugin's modules, ready for the catalogue. Whatever was not turned on isn't in them (D42).
export async function opened(p: Given, file: Buffer, onStopped?: (reason: string) => void): Promise<Added> {
  const approved = manifestSchema.parse(p.modules);
  if (p.kind === "tool") {
    const tool = readTool(file);
    return modules(p, { destinations: [toolModule(tool)] }, toolManifest(tool), new Map());
  }
  const files = unpacked(file);
  const box = await Box.open(
    p.package,
    entryOf(packageOf(files)),
    files,
    [...new Set(approved.modules.flatMap((m) => m.hosts))],
    onStopped,
  );
  try {
    const plugin = remotePlugin(box, approved);
    // B238: the same contract check a built-in passes, held to the manifest the admin was shown.
    const { manifest, problems } = check(p.modules, plugin);
    if (problems.length) throw new Error(problems.join(". "));
    return { ...modules(p, plugin, manifest, files), box };
  } catch (err) {
    box.close();
    throw err;
  }
}

export function modules(p: Given, plugin: Plugin, manifest: Manifest, files: Map<string, Buffer>): Added {
  const may = (x: Permission) => p.allowed.includes(x);
  const dest = new Map((plugin.destinations ?? []).map((m) => [m.name, m]));
  const src = new Map((plugin.sources ?? []).map((m) => [m.name, m]));
  const added: Added = { destinations: new Map(), sources: new Map(), parts: new Map() };
  for (const spec of manifest.modules) {
    const id = toolId(p.package, spec.name);
    const code = spec.browser && files.get(posix.normalize(spec.browser));
    const script = code && known(code, spec.name, id);
    if (spec.browser && !script) throw new Error(`its script ${spec.browser} isn't inside its file`);
    if (spec.kind === "source") {
      // One that runs on the page is nothing without its script (B341).
      if (!may("bring") || (script && !may("script"))) continue;
      added.sources.set(id, { ...src.get(spec.name)!, name: id });
      if (script) added.parts.set(id, script);
      continue;
    }
    if (!may("send")) continue;
    const whole = { ...dest.get(spec.name)!, name: id, purposes: spec.purposes };
    const module = spec.personal && may("personal") ? whole : unseeing(whole);
    if (script && may("script")) {
      added.parts.set(id, script);
      added.destinations.set(id, module);
    } else if (module.server) {
      // Its script stays off the site, so it works from the server only.
      const { browser: _, ...server } = module;
      added.destinations.set(id, { ...server, defaultPath: "server" });
    }
  }
  return added;
}

// B290: whether a file opens here, before it takes the place of one that works.
export async function tryFile(p: Inspected, file: Buffer, allowed: readonly Permission[]): Promise<void> {
  try {
    (await opened({ package: p.package, kind: p.kind, modules: p.manifest, allowed }, file)).box?.close();
  } catch (err) {
    throw new PluginError(
      `${p.package}@${p.version} doesn't start, so nothing was changed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// Its script announces itself by its own name on the page. This puts it under its id, and leaves
// whoever else has that name there alone.
export const known = (script: Buffer, name: string, id: string) =>
  Buffer.concat([
    Buffer.from(`(()=>{const p=globalThis.__ol_parts??={},n=${JSON.stringify(name)},had=p[n];delete p[n];try{\n`),
    script,
    Buffer.from(`\n}finally{if(p[n])p[${JSON.stringify(id)}]=p[n];if(had)p[n]=had;else delete p[n]}})();\n`),
  ]);
