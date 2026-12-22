import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { encryptSecrets } from "@fluxwren/config";
import { asSystem, connections, plugins, workspaces } from "@fluxwren/db";
import { coreName, inspect, manifestSchema, PluginError, type Manifest } from "@fluxwren/plugins";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { ApiError, type ApiDeps, type Env } from "./context.js";

const pick = z.object({ package: z.string().trim().min(1).max(214), version: z.string().trim().min(1).max(64) });
// A lookup may leave the version out for the latest (B228). Install always names the one shown.
const lookup = pick.extend({ version: z.string().trim().max(64).optional().transform((v) => v || undefined) });

// D30, B201: plugins, for the whole instance, so only an instance admin manages them. Each loads
// when the api, ingest and worker next start.
export function pluginRoutes(deps: ApiDeps) {
  const api = new Hono<Env>();
  const admin = (c: Context<Env>) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin manages plugins");
  };
  const look = async (b: { package: string; version: string | undefined }) => {
    let plugin;
    try {
      plugin = await inspect(b.package, b.version, deps.fetch ?? fetch, deps.registry);
    } catch (err) {
      if (err instanceof PluginError) throw new ApiError(400, err.message);
      throw err;
    }
    // B240: a version the index blocks never installs.
    const blocked = deps.index?.blocked(plugin.package, plugin.version);
    if (blocked) throw new ApiError(409, `The plugin index blocks ${plugin.package}@${plugin.version}: ${blocked}`);
    return plugin;
  };

  api.get("/plugins", async (c) => {
    admin(c);
    const rows = await asSystem(deps.db, (tx) => tx.select().from(plugins).orderBy(asc(plugins.package)));
    const installed = new Set(rows.map((r) => r.package));
    // B244: removal waits on these, so the page names them all.
    const users = new Map<string, { id: string; name: string }[]>();
    for (const r of rows) users.set(r.package, await usedBy(manifestSchema.parse(r.modules).modules.map((m) => m.name).filter((n) => !coreName(n))));
    return c.json({
      plugins: rows.map(({ lock: _, ...r }) => {
        const loaded = deps.plugins?.loaded.find((p) => p.package === r.package);
        // Loaded as another version or switch, or not yet: the next sync loads this (B235).
        const status = loaded && loaded.version === r.version && loaded.browser === r.browser ? loaded.status : "loading";
        return { ...r, usedBy: users.get(r.package), tier: deps.index?.entry(r.package)?.tier ?? null, status, ...(status === "refused" && loaded?.reason && { reason: loaded.reason }) };
      }),
      // B245: every workspace here, for the admin to choose from.
      workspaces: await asSystem(deps.db, (tx) => tx.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).orderBy(asc(workspaces.name))),
      // B239: what the index lists that isn't here yet. Built-ins always are.
      index: (deps.index?.entries ?? []).filter((e) => e.tier !== "built-in" && !installed.has(e.package)),
    });
  });

  // B201: what a package declares, shown before install. Nothing of it runs.
  api.post("/plugins/inspect", async (c) => {
    admin(c);
    const plugin = await look(await body(c.req.raw, lookup));
    const taken = await takenBy(plugin.package, plugin.manifest);
    return c.json({ plugin, ...(taken && { taken }) });
  });

  // Pins the version and integrity the admin was shown. A package that changed since is refused.
  api.post("/plugins", async (c) => {
    admin(c);
    const b = await body(c.req.raw, pick.extend({ integrity: z.string().min(1).max(200) }));
    const plugin = await look(b);
    if (plugin.integrity !== b.integrity) throw new ApiError(409, "the package is not the one you inspected. Inspect it again");
    const taken = await takenBy(plugin.package, plugin.manifest);
    if (taken) throw new ApiError(409, taken);
    // B237: the tree npm resolves now is the one every process installs.
    let lock: unknown = null;
    try {
      lock = (await deps.plugins?.lockFor(plugin.package, plugin.version, plugin.integrity)) ?? null;
    } catch (err) {
      throw new Error(`npm could not resolve ${plugin.package}@${plugin.version}: ${err instanceof Error ? err.message : String(err)}`);
    }
    const values = { version: plugin.version, integrity: plugin.integrity, modules: plugin.manifest, lock, blocked: null, installedBy: c.get("actor").email, installedAt: deps.now() };
    // A new version's browser part is off until enabled again, as its code is new.
    await asSystem(deps.db, (tx) =>
      tx
        .insert(plugins)
        .values({ package: plugin.package, ...values })
        .onConflictDoUpdate({ target: plugins.package, set: { ...values, browser: sql`${plugins.browser} and ${plugins.version} = ${plugin.version}` } }),
    );
    loadSoon();
    return c.json({ plugin: { package: plugin.package, version: plugin.version }, message: "Installed. It loads in a few seconds." }, 201);
  });

  // B245: which workspaces may use it. One that still uses it can't be left out.
  api.put("/plugins/workspaces", async (c) => {
    admin(c);
    const b = await body(c.req.raw, z.object({ package: z.string().min(1).max(214), workspaces: z.array(z.uuid()).max(10_000).nullable() }));
    const [row] = await asSystem(deps.db, (tx) => tx.select().from(plugins).where(eq(plugins.package, b.package)));
    if (!row) throw new ApiError(404, `${b.package} is not installed`);
    const chosen = b.workspaces && [...new Set(b.workspaces)];
    if (chosen) {
      const left = (await usedBy(manifestSchema.parse(row.modules).modules.map((m) => m.name))).filter((u) => !chosen.includes(u.id));
      if (left.length) throw new ApiError(409, `${left.map((u) => u.name).join(", ")} still ${left.length === 1 ? "uses" : "use"} it. Remove it there first`);
      const known = chosen.length ? await asSystem(deps.db, (tx) => tx.select({ id: workspaces.id }).from(workspaces).where(inArray(workspaces.id, chosen))) : [];
      if (known.length !== chosen.length) throw new ApiError(400, "one of these workspaces does not exist");
    }
    await asSystem(deps.db, (tx) => tx.update(plugins).set({ workspaces: chosen }).where(eq(plugins.package, b.package)));
    return c.json({ package: b.package, workspaces: chosen });
  });

  // B201: a browser part runs on the sites, so it is enabled on its own.
  api.patch("/plugins", async (c) => {
    admin(c);
    const b = await body(c.req.raw, z.object({ package: z.string().min(1).max(214), browser: z.boolean() }));
    const [row] = await asSystem(deps.db, (tx) => tx.select().from(plugins).where(eq(plugins.package, b.package)));
    if (!row) throw new ApiError(404, `${b.package} is not installed`);
    if (b.browser && !manifestSchema.parse(row.modules).modules.some((m) => m.browser)) throw new ApiError(400, `${b.package} has no browser part`);
    await asSystem(deps.db, (tx) => tx.update(plugins).set({ browser: b.browser }).where(eq(plugins.package, b.package)));
    loadSoon();
    return c.json({ package: b.package, browser: b.browser, message: b.browser ? "Its browser part reaches the sites in a minute or so." : "Its browser part leaves the sites in a minute or so." });
  });

  // Refused while a workspace's draft or published config, or a source, uses one of its modules.
  // B241: what still waits to be sent ends, and the keys saved for its tools go.
  api.delete("/plugins", async (c) => {
    admin(c);
    const pkg = c.req.query("package") ?? "";
    const [row] = await asSystem(deps.db, (tx) => tx.select().from(plugins).where(eq(plugins.package, pkg)));
    if (!row) throw new ApiError(404, `${pkg} is not installed`);
    // A plugin refused for taking a built-in's name never had that name's connections.
    const modules = manifestSchema.parse(row.modules).modules.filter((m) => !coreName(m.name));
    const users = await usedBy(modules.map((m) => m.name));
    if (users.length) throw new ApiError(409, `${users.map((u) => u.name).join(", ")} still ${users.length === 1 ? "uses" : "use"} ${row.package}. Remove it there first`);
    const names = modules.map((m) => m.name);
    const now = deps.now();
    const ended = await asSystem(deps.db, async (tx) => {
      await tx.delete(plugins).where(eq(plugins.package, pkg));
      if (!names.length) return 0;
      const gone = await tx
        .update(connections)
        .set({ secrets: encryptSecrets(deps.secretKey, {}), hints: {}, deletedAt: now })
        .where(and(inArray(connections.module, names), isNull(connections.deletedAt)))
        .returning({ workspaceId: connections.workspaceId, name: connections.name });
      for (const g of gone) await audit(tx, g.workspaceId, c.get("actor"), now, "connection.remove", g.name, { plugin: pkg });
      const waiting = await tx.execute(sql`
        update deliveries d set status = 'skipped', skip_reason = 'plugin removed', next_at = null, waiting_for = null, updated_at = ${now.toISOString()}
        from config_versions v
        where v.workspace_id = d.workspace_id and v.version = d.config_version and d.path = 'server' and d.status in ('pending', 'retrying')
          and v.body->'destinations'->d.destination->>'module' in (${sql.join(names.map((n) => sql`${n}`), sql`, `)})`);
      return waiting.rowCount ?? 0;
    });
    loadSoon();
    return c.json({ package: pkg, message: ended ? `Removed. ${ended} waiting ${ended === 1 ? "event" : "events"} won't be sent.` : "Removed." });
  });

  // This process picks a change up now, without holding the request on npm. The others do on their next sync.
  function loadSoon() {
    deps.plugins?.sync().catch((err) => process.stderr.write(`plugins not synced: ${err instanceof Error ? err.message : String(err)}\n`));
  }

  // The workspaces whose draft or published config, or a source, uses one of these modules.
  async function usedBy(names: string[]): Promise<{ id: string; name: string }[]> {
    if (!names.length) return [];
    const list = sql.join(names.map((n) => sql`${n}`), sql`, `);
    const uses = (body: ReturnType<typeof sql>) => sql`exists (select 1 from jsonb_each(coalesce(${body}->'destinations', '{}'::jsonb)) x where x.value->>'module' in (${list}))`;
    const rows = await asSystem(deps.db, (tx) =>
      tx.execute<{ id: string; name: string }>(sql`
        select w.id, w.name from workspaces w
        where exists (select 1 from sources s where s.workspace_id = w.id and s.module in (${list}))
           or exists (select 1 from drafts d where d.workspace_id = w.id and ${uses(sql`d.body`)})
           or exists (select 1 from config_versions v where v.workspace_id = w.id and v.version = (select max(version) from config_versions x where x.workspace_id = w.id) and ${uses(sql`v.body`)})
        order by w.name`),
    );
    return rows.rows;
  }

  // Another installed plugin with a module of the same name.
  async function takenBy(pkg: string, manifest: Manifest): Promise<string | undefined> {
    const rows = await asSystem(deps.db, (tx) => tx.select().from(plugins));
    for (const r of rows) {
      if (r.package === pkg) continue;
      const clash = manifestSchema.parse(r.modules).modules.find((m) => manifest.modules.some((x) => x.name === m.name));
      if (clash) return `${r.package} already has a module named ${clash.name}`;
    }
    return undefined;
  }

  return api;
}
