import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname, posix, resolve } from "node:path";
import { and, eq } from "drizzle-orm";
import { asSystem, pluginFiles, plugins, type Db } from "@olanva/db";
import { browserParts, catalogue, type DestinationModule } from "@olanva/destinations";
import {
  blockedBecause,
  check,
  kitMismatch,
  manifestSchema,
  pluginIndexSchema,
  toolFileSchema,
  toolManifest,
  toolModule,
  type IndexEntry,
  type Manifest,
  type Permission,
  type Plugin,
  type ToolFile,
} from "@olanva/plugin-kit";
import { connectors, type SourceModule } from "@olanva/sources";
import { unseeing } from "./personal.js";
import { Box } from "./sealed/box.js";
import { remotePlugin } from "./sealed/remote.js";
import { unpack } from "./tar.js";

// D30, D40, D42: a plugin is a file an admin gave, or a link to one. A packed package is code, run
// sealed. Its package.json declares its modules and asks for what they need, so the console shows
// that before any of it runs (B201), and it gets no more. A tool file has no code.

const NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export { asksFor, manifestSchema, PERMISSIONS, type Manifest, type Permission } from "@olanva/plugin-kit";
export { packedKit } from "./kit.js";
export { checkUpdates } from "./updates.js";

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
const integrityOf = (file: Buffer) => `sha512-${createHash("sha512").update(file).digest("base64")}`;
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
const isPublic = (name: string, host = name.replace(/\.$/, "")) =>
  !isIP(host.replace(/^\[|\]$/g, "")) &&
  host.includes(".") &&
  !/\.(local|localhost|internal|lan|home|corp|svc|arpa)$/i.test(host);

// B284: a plugin where its author keeps it, such as a release on GitHub. It is read once, and what
// was read is what is kept.
export async function fetchFile(url: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
  const signal = AbortSignal.timeout(30_000);
  let host = "";
  let res: Response | undefined;
  // Each step of a redirect is held to the same rule, as a release on GitHub takes one.
  for (let at = url, hop = 0; !res; hop++) {
    if (!/^https:\/\//i.test(at) || !URL.canParse(at))
      throw new PluginError(
        hop ? `${host} sends to an address that isn't https` : "Give a link that starts with https",
      );
    const u = new URL(at);
    host = u.host;
    if (!isPublic(u.hostname))
      throw new PluginError(`${host} is an address inside a network, not where a plugin is shared`);
    let got: Response;
    try {
      got = await fetcher(at, { signal, redirect: "manual" });
    } catch (err) {
      throw new PluginError(`${host} can't be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    const next = got.status >= 300 && got.status < 400 ? got.headers.get("location") : null;
    if (next === null) res = got;
    else if (hop === 5 || !URL.canParse(next, u)) throw new PluginError(`${host} sends elsewhere too many times`);
    else at = new URL(next, u).href;
  }
  if (!res.ok) throw new PluginError(`${host} answered ${res.status}, so there is no file at that link`);
  // A page about the file, not the file.
  if (/^text\/html/i.test(res.headers.get("content-type") ?? ""))
    throw new PluginError("That link opens a page. Use the link of the file itself, ending in .tgz or .json");
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MOST_BYTES) throw new PluginError("A plugin file is at most 5 MB");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
function unpacked(file: Buffer): Map<string, Buffer> {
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
function packageOf(files: Map<string, Buffer>): PackageJson {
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

// What a process has loaded, by the version and permissions it last saw.
export type Loaded = {
  package: string;
  version: string;
  integrity: string;
  allowed: string;
  status: "loaded" | "refused" | "off";
  reason?: string;
};
export const allowedKey = (r: { allowed: readonly string[] }) => [...r.allowed].sort().join();

type Row = typeof plugins.$inferSelect;
// What a loaded plugin put in the catalogue, so it can be taken out again.
type Added = {
  destinations: Map<string, DestinationModule<any>>;
  sources: Map<string, SourceModule<any>>;
  parts: Map<string, Buffer>;
  box?: Box;
};

// D30: the admin's plugins, kept in step with the plugins table while the process runs. Each runs in
// a box of its own. One whose hash differs from the one the admin saw is refused, so every replica
// runs the same code.
export class Plugins {
  loaded: Loaded[] = [];
  private added = new Map<string, Added>();
  // Where each script a site can load is.
  private paths = new Map<string, string>();
  private seen = "";
  private at = 0;
  private running: Promise<Loaded[]> | undefined;

  constructor(
    private db: Db,
    private opts: { dir: string; retryMs?: number; now?: () => number },
  ) {}

  // One sync at a time. A caller during one gets its result.
  sync(): Promise<Loaded[]> {
    return (this.running ??= this.run().finally(() => (this.running = undefined)));
  }

  // B235: checks the table every few seconds, so a change needs no restart.
  watch(ms = 5_000): () => void {
    const t = setInterval(() => {
      this.sync().catch((err) =>
        process.stderr.write(`plugins not synced: ${err instanceof Error ? err.message : String(err)}\n`),
      );
    }, ms);
    t.unref();
    return () => clearInterval(t);
  }

  // Kept on its row, as the process it happened in isn't the one the tools page asks.
  private troubled(r: Row, reason: string): void {
    const trouble = { reason, at: new Date((this.opts.now ?? Date.now)()).toISOString() };
    asSystem(this.db, (tx) =>
      tx
        .update(plugins)
        .set({ trouble })
        .where(and(eq(plugins.package, r.package), eq(plugins.integrity, r.integrity))),
    ).catch(() => undefined);
  }

  private async run(): Promise<Loaded[]> {
    const now = (this.opts.now ?? Date.now)();
    const rows = await asSystem(this.db, (tx) => tx.select().from(plugins));
    const seen = JSON.stringify(
      rows.map((r) => [r.package, r.kind, r.version, r.integrity, allowedKey(r), r.enabled, r.blocked]).sort(),
    );
    // A refused plugin is tried again now and then, as a full disk may have room.
    const retry = this.loaded.some((l) => l.status === "refused") && now - this.at >= (this.opts.retryMs ?? 60_000);
    if (seen === this.seen && !retry) return this.loaded;

    // Everything that waits happens first. The catalogue then changes in one step, as routing reads it.
    const same = (r: Row) =>
      this.loaded.find(
        (l) =>
          l.package === r.package &&
          l.version === r.version &&
          l.integrity === r.integrity &&
          l.allowed === allowedKey(r) &&
          l.status === "loaded",
      );
    const next: Loaded[] = [];
    const adds = new Map<string, Added>();
    const paths = new Map(this.paths);
    for (const r of rows) {
      if (!r.enabled) {
        next.push({
          package: r.package,
          version: r.version,
          integrity: r.integrity,
          allowed: allowedKey(r),
          status: "off",
        });
        continue;
      }
      // B240: a version the index blocks stops on every process, and says why.
      if (r.blocked) {
        next.push({
          package: r.package,
          version: r.version,
          integrity: r.integrity,
          allowed: allowedKey(r),
          status: "refused",
          reason: `The plugin index blocks this version: ${r.blocked}`,
        });
        continue;
      }
      const kept = same(r);
      if (kept) {
        next.push(kept);
        adds.set(r.package, this.added.get(r.package)!);
        continue;
      }
      try {
        // B236: a host upgrade can leave an installed plugin outside the kit range it names.
        const mismatch = kitMismatch(manifestSchema.parse(r.modules).kit);
        if (mismatch) throw new Error(mismatch);
        const added = await opened(r, await fileOf(this.db, r), (reason) => this.troubled(r, reason));
        for (const [name, body] of added.parts) paths.set(name, await partOf(body, this.opts.dir));
        adds.set(r.package, added);
        next.push({
          package: r.package,
          version: r.version,
          integrity: r.integrity,
          allowed: allowedKey(r),
          status: "loaded",
        });
      } catch (err) {
        // The process runs on, and events for these modules wait until it loads (B129).
        const reason = err instanceof Error ? err.message : String(err);
        process.stderr.write(`plugin ${r.package}@${r.version} not loaded: ${reason}\n`);
        next.push({
          package: r.package,
          version: r.version,
          integrity: r.integrity,
          allowed: allowedKey(r),
          status: "refused",
          reason,
        });
      }
    }
    for (const a of this.added.values()) {
      for (const [name, m] of a.destinations) if (catalogue[name] === m) delete catalogue[name];
      for (const [name, m] of a.sources) if (connectors[name] === m) delete connectors[name];
      for (const name of a.parts.keys()) if (browserParts.get(name) === this.paths.get(name)) browserParts.delete(name);
    }
    for (const a of adds.values()) {
      for (const [name, m] of a.destinations) catalogue[name] = m;
      for (const [name, m] of a.sources) connectors[name] = m;
      for (const name of a.parts.keys()) browserParts.set(name, paths.get(name)!);
    }
    for (const a of this.added.values()) if (![...adds.values()].includes(a)) a.box?.close();
    this.added = adds;
    this.paths = paths;
    this.loaded = next;
    this.seen = seen;
    this.at = now;
    return next;
  }
}

// The file an admin gave, the same one byte for byte.
async function fileOf(db: Db, r: Row): Promise<Buffer> {
  const [kept] = await asSystem(db, (tx) =>
    tx.select({ body: pluginFiles.body }).from(pluginFiles).where(eq(pluginFiles.package, r.package)),
  );
  if (!kept) throw new Error("its file is gone. Add it again");
  if (integrityOf(kept.body) !== r.integrity)
    throw new Error("its integrity hash differs from the one pinned at install");
  return kept.body;
}
// What opening a plugin needs to know: what it asks for, and what of that an admin turned on.
type Given = { package: string; kind: "file" | "tool"; modules: unknown; allowed: readonly Permission[] };

// A plugin's modules, ready for the catalogue. Whatever was not turned on isn't in them (D42).
async function opened(p: Given, file: Buffer, onStopped?: (reason: string) => void): Promise<Added> {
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

function modules(p: Given, plugin: Plugin, manifest: Manifest, files: Map<string, Buffer>): Added {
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
const known = (script: Buffer, name: string, id: string) =>
  Buffer.concat([
    Buffer.from(`(()=>{const p=globalThis.__ol_parts??={},n=${JSON.stringify(name)},had=p[n];delete p[n];try{\n`),
    script,
    Buffer.from(`\n}finally{if(p[n])p[${JSON.stringify(id)}]=p[n];if(had)p[n]=had;else delete p[n]}})();\n`),
  ]);

// Its script, as a file the collector can put on a site.
async function partOf(body: Buffer, dir: string): Promise<string> {
  const to = resolve(dir, "parts", `${createHash("sha256").update(body).digest("hex")}.js`);
  await mkdir(dirname(to), { recursive: true });
  const aside = `${to}.${randomUUID()}`;
  await writeFile(aside, body);
  await rename(aside, to);
  return to;
}

// The file its package exports, as Node would import it.
function entryOf(pj: PackageJson): string {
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

// D37: the plugin index the api lists from and blocks by, read from OLANVA_PLUGIN_INDEX, a URL or
// a file. A refresh that fails keeps the last copy, so an unreachable index changes nothing.
export class PluginIndex {
  entries: IndexEntry[] = [];

  constructor(
    private source: string,
    private fetcher: typeof fetch = fetch,
  ) {}

  async refresh(): Promise<IndexEntry[]> {
    const text = /^https?:\/\//.test(this.source)
      ? await this.fetcher(this.source, { signal: AbortSignal.timeout(15_000) }).then((res) => {
          if (!res.ok) throw new Error(`the plugin index answered HTTP ${res.status}`);
          return res.text();
        })
      : await readFile(this.source, "utf8");
    this.entries = pluginIndexSchema.parse(JSON.parse(text)).plugins;
    return this.entries;
  }

  entry(pkg: string): IndexEntry | undefined {
    return this.entries.find((e) => e.package === pkg);
  }

  // What it says of this very file, as anyone can give theirs a listed plugin's name (B359).
  entryOf(pkg: string, integrity: string): IndexEntry | undefined {
    const e = this.entry(pkg);
    return e?.latest?.integrity === integrity ? e : undefined;
  }

  blocked(pkg: string, version: string): string | undefined {
    return blockedBecause(this.entry(pkg), version);
  }
}

// B240: marks each installed version the index blocks, and clears one it no longer does, so
// every process's next sync stops or starts it.
export async function applyBlocks(db: Db, index: PluginIndex): Promise<void> {
  const rows = await asSystem(db, (tx) => tx.select().from(plugins));
  for (const r of rows) {
    const reason = index.blocked(r.package, r.version) ?? null;
    if (reason !== r.blocked)
      await asSystem(db, (tx) => tx.update(plugins).set({ blocked: reason }).where(eq(plugins.package, r.package)));
  }
}
