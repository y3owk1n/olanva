import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { browserParts, catalogue, connectors } from "@olanva/catalogue";
import { type Db, asSystem, pluginFiles, plugins } from "@olanva/db";
import { kitMismatch, manifestSchema } from "@olanva/plugin-kit";
import { and, eq } from "drizzle-orm";
import { integrityOf } from "./file.js";
import { type Added, opened } from "./open.js";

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

// Its script, as a file the collector can put on a site.
async function partOf(body: Buffer, dir: string): Promise<string> {
  const to = resolve(dir, "parts", `${createHash("sha256").update(body).digest("hex")}.js`);
  await mkdir(dirname(to), { recursive: true });
  const aside = `${to}.${randomUUID()}`;
  await writeFile(aside, body);
  await rename(aside, to);
  return to;
}
