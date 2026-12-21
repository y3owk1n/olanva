import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { asSystem, plugins, type Db } from "@fluxwren/db";
import { browserParts, catalogue, type DestinationModule } from "@fluxwren/destinations";
import { connectors, type SourceModule } from "@fluxwren/sources";

// D30: plugins are npm packages that export catalogue modules. Self-hosted, a plugin is trusted
// code an instance admin chose. Its package.json declares its modules, the hosts they call and
// the purposes they need, so the console shows them before anything is installed (B201).

const NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export const manifestSchema = z.strictObject({
  modules: z
    .array(
      z.strictObject({
        kind: z.enum(["destination", "source"]),
        name: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/, "lowercase letters, digits and -"),
        title: z.string().min(1).max(100),
        hosts: z.array(z.string().regex(/^(\*\.)?[a-z0-9.-]+$/i, "a host name such as api.example.com").max(253)).max(50),
        purposes: z.array(z.string().min(1).max(40)).max(10),
        // Where its browser part is in the package, when it has one.
        browser: z.string().min(1).max(200).optional(),
      }),
    )
    .min(1)
    .max(20),
});
export type Manifest = z.infer<typeof manifestSchema>;
export type Inspected = { package: string; version: string; integrity: string; manifest: Manifest };

// A refusal the admin can act on, as opposed to npm being down.
export class PluginError extends Error {}

// The core modules, before any plugin adds to the catalogue. A plugin never takes one's name.
const CORE = new Set([...Object.keys(catalogue), ...Object.keys(connectors)]);
export const coreName = (name: string) => CORE.has(name);

// B201: what a package version declares, read from the registry without running any of it.
// No version means the latest, which is then shown and pinned like any other (B228).
export async function inspect(pkg: string, version: string | undefined, fetcher: typeof fetch = fetch, registry = "https://registry.npmjs.org"): Promise<Inspected> {
  if (!NAME.test(pkg)) throw new PluginError(`${pkg} is not an npm package name`);
  if (version !== undefined && !VERSION.test(version)) throw new PluginError("give an exact version, such as 1.2.3, or leave it empty for the latest");
  const at = version ?? "latest";
  const res = await fetcher(`${registry}/${pkg.replace("/", "%2F")}/${at}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) throw new PluginError(version ? `npm has no ${pkg}@${version}` : `npm has no package named ${pkg}`);
  if (!res.ok) throw new Error(`npm answered HTTP ${res.status} for ${pkg}@${at}`);
  const meta = (await res.json()) as { version?: unknown; dist?: { integrity?: unknown }; fluxwren?: unknown };
  if (version === undefined) {
    if (typeof meta.version !== "string" || !VERSION.test(meta.version)) throw new PluginError(`npm gives no exact latest version for ${pkg}`);
    version = meta.version;
  }
  const integrity = meta.dist?.integrity;
  if (typeof integrity !== "string" || !integrity.startsWith("sha512-")) throw new PluginError(`npm gives no sha512 integrity for ${pkg}@${version}`);
  if (meta.fluxwren === undefined) throw new PluginError(`${pkg} is not a Fluxwren plugin: its package.json has no fluxwren field naming its modules`);
  const parsed = manifestSchema.safeParse(meta.fluxwren);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    throw new PluginError(`${pkg} is not a Fluxwren plugin: its package.json needs a fluxwren field naming its modules (fluxwren.${i.path.join(".")}: ${i.message})`);
  }
  for (const m of parsed.data.modules) if (coreName(m.name)) throw new PluginError(`${pkg} has a module named ${m.name}, which is a built-in module's name`);
  return { package: pkg, version, integrity, manifest: parsed.data };
}

// Installs the packages named in dir/package.json, with their scripts off.
export type Installer = (dir: string) => Promise<void>;
// npm as shipped beside this node binary, so it runs without npm on PATH.
const npmInstall: Installer = async (dir) => {
  const cli = resolve(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js");
  await promisify(execFile)(process.execPath, [cli, "install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, timeout: 300_000 });
};

// What a process loaded at start, by the version and browser switch it saw then.
export type Loaded = { package: string; version: string; browser: boolean; status: "loaded" | "refused"; reason?: string };

type Lock = Record<string, { version?: string; integrity?: string }>;
async function readLock(dir: string): Promise<Lock> {
  try {
    const lock = JSON.parse(await readFile(join(dir, "node_modules", ".package-lock.json"), "utf8")) as { packages?: Record<string, { version?: string; integrity?: string }> };
    return Object.fromEntries(Object.entries(lock.packages ?? {}).map(([k, v]) => [k.replace(/^node_modules\//, ""), v]));
  } catch {
    return {};
  }
}

// D30: at start, every process installs the pinned set into dir and adds the modules to the
// catalogue. A package whose integrity differs from the pinned hash is refused, so every replica
// runs the same code. A browser part is left out until an admin enables it (B201).
export async function loadPlugins(db: Db, opts: { dir: string; install?: Installer }): Promise<Loaded[]> {
  const rows = await asSystem(db, (tx) => tx.select().from(plugins));
  if (!rows.length) return [];
  let lock = await readLock(opts.dir);
  if (!rows.every((r) => lock[r.package]?.version === r.version)) {
    const dependencies = Object.fromEntries(rows.map((r) => [r.package, r.version]));
    try {
      await mkdir(opts.dir, { recursive: true });
      await writeFile(join(opts.dir, "package.json"), `${JSON.stringify({ private: true, dependencies }, null, 2)}\n`);
      await (opts.install ?? npmInstall)(opts.dir);
    } catch (err) {
      // The process still starts, and events for these modules wait for the next start (B129).
      const reason = `could not install: ${err instanceof Error ? err.message : String(err)}`;
      process.stderr.write(`plugins not loaded: ${reason}\n`);
      return rows.map((r) => ({ package: r.package, version: r.version, browser: r.browser, status: "refused", reason }));
    }
    lock = await readLock(opts.dir);
  }
  const out: Loaded[] = [];
  for (const r of rows) {
    try {
      await loadOne(r, lock, opts.dir);
      out.push({ package: r.package, version: r.version, browser: r.browser, status: "loaded" });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      process.stderr.write(`plugin ${r.package}@${r.version} not loaded: ${reason}\n`);
      out.push({ package: r.package, version: r.version, browser: r.browser, status: "refused", reason });
    }
  }
  return out;
}

type Row = typeof plugins.$inferSelect;
type Exported = { destinations?: DestinationModule<any>[]; sources?: SourceModule<any>[] };

async function loadOne(r: Row, lock: Lock, dir: string): Promise<void> {
  const l = lock[r.package];
  if (!l) throw new Error("npm did not install it");
  if (l.version !== r.version) throw new Error(`npm installed ${l.version}, not the pinned ${r.version}`);
  if (l.integrity !== r.integrity) throw new Error("its integrity hash differs from the one pinned at install");
  const manifest = manifestSchema.parse(r.modules);
  const root = resolve(dir, "node_modules", r.package);
  const pj = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const mod = await import(pathToFileURL(inside(root, entryOf(pj))).href);
  const exported = (mod.fluxwren ?? mod.default?.fluxwren ?? mod.default ?? {}) as Exported;
  const dest = new Map((exported.destinations ?? []).map((m) => [m.name, m]));
  const src = new Map((exported.sources ?? []).map((m) => [m.name, m]));
  // Every module it exports is declared, so the hosts and purposes shown cover all of it.
  const declared = new Set(manifest.modules.map((m) => `${m.kind}:${m.name}`));
  for (const name of dest.keys()) if (!declared.has(`destination:${name}`)) throw new Error(`it exports the destination ${name}, which its manifest does not declare`);
  for (const name of src.keys()) if (!declared.has(`source:${name}`)) throw new Error(`it exports the source ${name}, which its manifest does not declare`);

  const adds: (() => void)[] = [];
  for (const spec of manifest.modules) {
    if (coreName(spec.name)) throw new Error(`${spec.name} is a built-in module's name`);
    if (spec.kind === "source") {
      const m = src.get(spec.name);
      if (!m) throw new Error(`it declares the source ${spec.name} but does not export it`);
      adds.push(() => (connectors[spec.name] = m));
      continue;
    }
    const m = dest.get(spec.name);
    if (!m) throw new Error(`it declares the destination ${spec.name} but does not export it`);
    if (m.browser && !spec.browser) throw new Error(`${spec.name} has a browser part its manifest does not declare`);
    // The console and publish read the settings as zod 4, which any copy of zod 4 satisfies.
    if (!(m.settings as { _zod?: unknown } | undefined)?._zod) throw new Error(`${spec.name} has settings that are not a zod 4 schema`);
    const module = { ...m, purposes: spec.purposes };
    if (spec.browser && r.browser) {
      const part = inside(root, spec.browser);
      await stat(part);
      adds.push(() => {
        browserParts.set(spec.name, part);
        catalogue[spec.name] = module;
      });
    } else if (module.server) {
      // Off the site until an admin enables the browser part, so server only meanwhile.
      const { browser: _, ...server } = module;
      adds.push(() => (catalogue[spec.name] = { ...server, defaultPath: "server" }));
    }
  }
  for (const add of adds) add();
}

// The file its package exports, as Node would import it.
function entryOf(pj: { exports?: unknown; module?: string; main?: string }): string {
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

// A path the package names, refused if it leads outside the package.
function inside(root: string, path: string): string {
  const full = resolve(root, path);
  if (!full.startsWith(root + sep)) throw new Error(`${path} is outside the package`);
  return full;
}
