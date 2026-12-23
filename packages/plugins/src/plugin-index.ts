import { readFile } from "node:fs/promises";
import { type Db, asSystem, plugins } from "@olanva/db";
import { type IndexEntry, blockedBecause, pluginIndexSchema } from "@olanva/plugin-kit";
import { eq } from "drizzle-orm";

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
