import { eq } from "drizzle-orm";
import { asSystem, plugins, type Db } from "@olanva/db";
import { isNewer, manifestSchema } from "@olanva/plugin-kit";
import { fetchFile } from "./fetch.js";
import { inspectFile } from "./file.js";
import type { PluginIndex } from "./plugin-index.js";

// B289: looks where each plugin says its newest file is, or at the link it was added from, and
// notes a newer version for an admin. It never adds one. A look that fails changes nothing.
export async function checkUpdates(
  db: Db,
  opts: { fetch?: typeof fetch; now: () => Date; index?: PluginIndex; package?: string },
): Promise<void> {
  const rows = (await asSystem(db, (tx) => tx.select().from(plugins))).filter(
    (r) => !opts.package || r.package === opts.package,
  );
  for (const r of rows) {
    // One turned off or blocked isn't reached out for.
    if (!r.enabled || r.blocked) continue;
    const listed = opts.index?.entry(r.package)?.latest;
    const url = manifestSchema.parse(r.modules).updates ?? r.link;
    let newer = listed && isNewer(listed.version, r.version) ? listed : null;
    if (!newer && url) {
      try {
        const p = inspectFile(await fetchFile(url, opts.fetch));
        // Only the same plugin, further on. Another one at its address is not an update.
        if (
          p.package === r.package &&
          p.kind === r.kind &&
          isNewer(p.version, r.version) &&
          !opts.index?.blocked(p.package, p.version)
        )
          newer = { version: p.version, url, integrity: p.integrity };
      } catch (err) {
        process.stderr.write(`no update read for ${r.package}: ${err instanceof Error ? err.message : String(err)}\n`);
        continue;
      }
    }
    await asSystem(db, (tx) =>
      tx.update(plugins).set({ newer, checkedAt: opts.now() }).where(eq(plugins.package, r.package)),
    );
  }
}
