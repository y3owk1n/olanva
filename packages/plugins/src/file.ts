// D30, D40, D42: a plugin is a file an admin gave, or a link to one. A packed package is code, run
// sealed. Its package.json declares its modules and asks for what they need, so the console shows
// that before any of it runs (B201), and it gets no more. A tool file has no code.

import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
  type Manifest,
  type ToolFile,
  kitMismatch,
  manifestSchema,
  toolFileSchema,
  toolManifest,
} from "@olanva/plugin-kit";
import { unpack } from "./tar.js";

const NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

// A refusal the admin can act on.
export class PluginError extends Error {}

// B359, D70: what a plugin's tool is known by here. Its maker picks the name, so the package goes in
// front, and it is never taken for a built-in or another plugin's of that name, now or after an upgrade.
export const toolId = (pkg: string, name: string) => `${pkg}:${name}`;

// An installed plugin's modules, each named by its id.
export const toolsOf = (r: { package: string; modules: unknown }) =>
  manifestSchema.parse(r.modules).modules.map((m) => ({ ...m, name: toolId(r.package, m.name) }));

// What a package.json says it adds, refused when it says too little or can't run here.
function declared(pkg: string, version: string, field: unknown): Manifest {
  if (field === undefined)
    throw new PluginError(`${pkg} is not an Olanva plugin: its package.json has no olanva field naming its modules`);
  const parsed = manifestSchema.safeParse(field);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    throw new PluginError(
      `${pkg} is not an Olanva plugin: its package.json needs an olanva field naming its modules (olanva.${i.path.join(".")}: ${i.message})`,
    );
  }
  // B236: it says which kit it was built for, and this Olanva has one in that range.
  if (!parsed.data.kit)
    throw new PluginError(
      `${pkg}@${version} names no plugin kit versions (olanva.kit), so it may not run on this Olanva`,
    );
  const mismatch = kitMismatch(parsed.data.kit);
  if (mismatch) throw new PluginError(`${pkg}@${version} can't run here: ${mismatch}`);
  // A host is a name an admin can judge. "*.com" or an address inside the network isn't.
  for (const h of parsed.data.modules.flatMap((m) => m.hosts))
    if (!isPublic(h.replace(/^\*\./, "")))
      throw new PluginError(`${pkg} asks to reach ${h}, which is too wide or inside a network`);
  return parsed.data;
}

// D40: a packed package (.tgz) is code, and JSON is a tool file, which has none.
export type Inspected = {
  kind: "file" | "tool";
  package: string;
  version: string;
  integrity: string;
  manifest: Manifest;
};

export const MOST_BYTES = 5 * 1024 * 1024;

export const integrityOf = (file: Buffer) => `sha512-${createHash("sha512").update(file).digest("base64")}`;

// What a file can rely on being here. Anything else it needs is packed inside it, as nothing is fetched for it.
const GIVEN = ["@olanva/plugin-kit", "zod"];

export function readTool(file: Buffer): ToolFile {
  let raw: unknown;
  try {
    raw = JSON.parse(file.toString("utf8"));
  } catch {
    throw new PluginError("This is neither a plugin packed as .tgz nor a tool file");
  }
  const parsed = toolFileSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const i = parsed.error.issues[0]!;
  throw new PluginError(`This tool file can't be used: ${i.path.length ? `${i.path.join(".")}, ` : ""}${i.message}`);
}

// What a file adds, read without running any of it (B284).
export function inspectFile(file: Buffer): Inspected {
  if (file.length > MOST_BYTES) throw new PluginError("A plugin file is at most 5 MB");
  const integrity = integrityOf(file);
  if (file[0] !== 0x1f || file[1] !== 0x8b) {
    const tool = readTool(file);
    return { kind: "tool", package: tool.name, version: tool.version, integrity, manifest: toolManifest(tool) };
  }
  const pj = packageOf(unpacked(file));
  const needs = Object.keys({ ...pj.dependencies, ...pj.peerDependencies }).filter((d) => !GIVEN.includes(d));
  if (needs.length)
    throw new PluginError(
      `${pj.name} needs ${needs.join(", ")}, which isn't inside the file. Bundle it into the plugin's own code, then pack it again`,
    );
  return {
    kind: "file",
    package: pj.name,
    version: pj.version,
    integrity,
    manifest: declared(pj.name, pj.version, pj.olanva),
  };
}

// A name others can reach, not this machine or one beside it. A public name can still lead inside,
// but what answers there would need a certificate for that name, as only https is used.
export const isPublic = (name: string, host = name.replace(/\.$/, "")) =>
  !isIP(host.replace(/^\[|\]$/g, "")) &&
  host.includes(".") &&
  !/\.(local|localhost|internal|lan|home|corp|svc|arpa)$/i.test(host);

export function unpacked(file: Buffer): Map<string, Buffer> {
  try {
    return unpack(file);
  } catch (err) {
    throw new PluginError(`The file can't be opened: ${err instanceof Error ? err.message : String(err)}`);
  }
}

type PackageJson = {
  name: string;
  version: string;
  exports?: unknown;
  module?: string;
  main?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  olanva?: unknown;
};

export function packageOf(files: Map<string, Buffer>): PackageJson {
  const text = files.get("package.json")?.toString("utf8");
  if (!text) throw new PluginError("This file isn't a packed plugin, as it has no package.json inside");
  let pj: Partial<PackageJson>;
  try {
    pj = JSON.parse(text) as Partial<PackageJson>;
  } catch {
    throw new PluginError("The file's package.json is not JSON");
  }
  if (typeof pj.name !== "string" || !NAME.test(pj.name))
    throw new PluginError("The file's package.json has no package name");
  if (typeof pj.version !== "string" || !VERSION.test(pj.version))
    throw new PluginError(`${pj.name} has no exact version, such as 1.2.3`);
  return pj as PackageJson;
}

// The file its package exports, as Node would import it.
export function entryOf(pj: PackageJson): string {
  const pick = (v: unknown): string | undefined => {
    if (typeof v === "string") return v;
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return pick(o["."]) ?? pick(o["import"]) ?? pick(o["node"]) ?? pick(o["default"]);
    }
    return undefined;
  };
  return pick(pj.exports) ?? pj.module ?? pj.main ?? "index.js";
}
