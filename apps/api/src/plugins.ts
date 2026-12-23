import type { InstalledPlugin } from "@olanva/api-types";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { encryptSecrets } from "@olanva/config";
import { asSystem, connections, pluginFiles, plugins, pluginVersions, workspaces } from "@olanva/db";
import {
  allowedKey,
  asksFor,
  checkUpdates,
  fetchFile,
  inspectFile,
  manifestSchema,
  MOST_BYTES,
  PERMISSIONS,
  PluginError,
  tryFile,
  type Inspected,
  toolsOf,
  type Manifest,
  type Permission,
} from "@olanva/plugins";
import { logged } from "./security-log.js";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, type ApiDeps, type Env } from "./context.js";

const link = z.object({ url: z.string().trim().min(1).max(2000) });
const allowing = z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length);
// How many earlier versions stay, to go back to.
const KEPT = 3;

// D30, B201: plugins, for the whole instance, so only an instance admin manages them.
export function pluginRoutes(deps: ApiDeps) {
  const api = new Hono<Env>();
  const admin = (c: Context<Env>) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin manages plugins");
  };
  api.get("/plugins", async (c) => {
    admin(c);
    const rows = await asSystem(deps.db, (tx) => tx.select().from(plugins).orderBy(asc(plugins.package)));
    const installed = new Set(rows.map((r) => r.package));
    // B244: removal waits on these, so the page names them all.
    const users = new Map<string, { id: string; name: string }[]>();
    for (const r of rows) users.set(r.package, await usedBy(toolsOf(r).map((m) => m.name)));
    const earlier = await asSystem(deps.db, (tx) =>
      tx
        .select({
          package: pluginVersions.package,
          version: pluginVersions.version,
          integrity: pluginVersions.integrity,
          modules: pluginVersions.modules,
          allowed: pluginVersions.allowed,
          installedAt: pluginVersions.installedAt,
          replacedAt: pluginVersions.replacedAt,
        })
        .from(pluginVersions)
        .orderBy(desc(pluginVersions.replacedAt)),
    );
    return c.json(
      answer<{ plugins: InstalledPlugin[]; workspaces: { id: string; name: string }[]; index: unknown[] }>({
        plugins: rows.map((r) => {
          const loaded = deps.plugins?.loaded.find((p) => p.package === r.package);
          // Loaded as another version or switch, or not yet: the next sync loads this (B235).
          const status =
            loaded &&
            loaded.integrity === r.integrity &&
            loaded.allowed === allowedKey(r) &&
            (loaded.status === "off") === !r.enabled
              ? loaded.status
              : "loading";
          return {
            ...r,
            modules: manifestSchema.parse(r.modules),
            earlier: earlier
              .filter((e) => e.package === r.package)
              .map((e) => ({ ...e, modules: manifestSchema.parse(e.modules) })),
            usedBy: users.get(r.package)!,
            tools: toolsOf(r).map((m) => m.name),
            status,
            ...(status === "refused" && loaded?.reason && { reason: loaded.reason }),
          };
        }),
        // B245: every workspace here, for the admin to choose from.
        workspaces: await asSystem(deps.db, (tx) =>
          tx.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).orderBy(asc(workspaces.name)),
        ),
        // B239: what the index lists that isn't here yet. Built-ins always are.
        index: (deps.index?.entries ?? []).filter((e) => e.latest && !installed.has(e.package)),
      }),
    );
  });

  // B201, B284: what a file adds, shown before any of it runs. It is sent, or read from a link.
  api.post("/plugins/file/inspect", async (c) => {
    admin(c);
    return c.json(await shown(await fileIn(c)));
  });
  api.post("/plugins/link/inspect", async (c) => {
    admin(c);
    const { url } = await body(c.req.raw, link);
    return c.json(await shown(await linked(url), url));
  });

  // integrity: the file the admin was shown. It is sent or read again, and has to be the same one.
  api.post("/plugins/file", async (c) => {
    admin(c);
    const allow = allowing.safeParse(c.req.query("allow")?.split(",").filter(Boolean));
    if (!allow.success) throw new ApiError(400, `say what it may do with allow, of ${PERMISSIONS.join(", ")}`);
    return keep(c, await fileIn(c), c.req.query("integrity"), allow.data);
  });
  api.post("/plugins/link", async (c) => {
    admin(c);
    const b = await body(c.req.raw, link.extend({ integrity: z.string().min(1).max(200), allow: allowing }));
    return keep(c, await linked(b.url), b.integrity, b.allow, b.url);
  });

  // The file back, to change it, share it or keep it.
  api.get("/plugins/file", async (c) => {
    admin(c);
    const pkg = c.req.query("package") ?? "";
    const [row] = await asSystem(deps.db, (tx) =>
      tx
        .select({ kind: plugins.kind, version: plugins.version, body: pluginFiles.body })
        .from(plugins)
        .innerJoin(pluginFiles, eq(pluginFiles.package, plugins.package))
        .where(eq(plugins.package, pkg)),
    );
    if (!row) throw new ApiError(404, `${pkg} was not added as a file`);
    const tool = row.kind === "tool";
    const name = `${pkg.replace(/^@/, "").replace("/", "-")}-${row.version}.${tool ? "json" : "tgz"}`;
    return c.body(new Uint8Array(row.body), 200, {
      "content-type": tool ? "application/json" : "application/gzip",
      "content-disposition": `attachment; filename="${name}"`,
      "x-content-type-options": "nosniff",
    });
  });

  // B245: which workspaces may use it. One that still uses it can't be left out.
  api.put("/plugins/workspaces", async (c) => {
    admin(c);
    const b = await body(
      c.req.raw,
      z.object({ package: z.string().min(1).max(214), workspaces: z.array(z.uuid()).max(10_000).nullable() }),
    );
    const [row] = await asSystem(deps.db, (tx) => tx.select().from(plugins).where(eq(plugins.package, b.package)));
    if (!row) throw new ApiError(404, `${b.package} is not installed`);
    const chosen = b.workspaces && [...new Set(b.workspaces)];
    if (chosen) {
      const left = (await usedBy(toolsOf(row).map((m) => m.name))).filter((u) => !chosen.includes(u.id));
      if (left.length)
        throw new ApiError(
          409,
          `${left.map((u) => u.name).join(", ")} still ${left.length === 1 ? "uses" : "use"} it. Remove it there first`,
        );
      const known = chosen.length
        ? await asSystem(deps.db, (tx) =>
            tx.select({ id: workspaces.id }).from(workspaces).where(inArray(workspaces.id, chosen)),
          )
        : [];
      if (known.length !== chosen.length) throw new ApiError(400, "one of these workspaces does not exist");
    }
    await asSystem(deps.db, (tx) =>
      tx.update(plugins).set({ workspaces: chosen }).where(eq(plugins.package, b.package)),
    );
    return c.json({ package: b.package, workspaces: chosen });
  });

  // B287, B290: what it may do, changed on its own, and whether it runs at all.
  api.patch("/plugins", async (c) => {
    admin(c);
    const b = await body(
      c.req.raw,
      z
        .object({ package: z.string().min(1).max(214), allow: allowing.optional(), enabled: z.boolean().optional() })
        .refine((x) => (x.allow === undefined) !== (x.enabled === undefined), "say what to change, allow or enabled"),
    );
    const row = await installed(b.package);
    const set = b.allow
      ? { allowed: allowable(row.package, manifestSchema.parse(row.modules), b.allow) }
      : { enabled: b.enabled! };
    await asSystem(deps.db, async (tx) => {
      await tx.update(plugins).set(set).where(eq(plugins.package, b.package));
      await logged(tx, {
        at: deps.now(),
        actor: c.get("actor").email,
        action: b.enabled === undefined ? "plugin.allow" : b.enabled ? "plugin.on" : "plugin.off",
        target: b.package,
        ...(b.allow && { detail: { allowed: b.allow } }),
      });
    });
    loadSoon();
    return c.json({
      package: b.package,
      ...set,
      message:
        b.enabled === undefined
          ? "Changed. It takes a few seconds."
          : b.enabled
            ? "Turned on. It loads in a few seconds."
            : "Turned off. Nothing of it runs.",
    });
  });

  // B289: looks for a newer version of one now. The api looks for all of them once a day.
  api.post("/plugins/check", async (c) => {
    admin(c);
    const row = await installed((await body(c.req.raw, z.object({ package: z.string().min(1).max(214) }))).package);
    await checkUpdates(deps.db, {
      package: row.package,
      now: deps.now,
      ...(deps.fetch && { fetch: deps.fetch }),
      ...(deps.index && { index: deps.index }),
    });
    return c.json({ newer: (await installed(row.package)).newer });
  });

  // B290: a version it had before, allowed again like any other.
  api.post("/plugins/back", async (c) => {
    admin(c);
    const b = await body(
      c.req.raw,
      z.object({ package: z.string().min(1).max(214), integrity: z.string().min(1).max(200), allow: allowing }),
    );
    const [old] = await asSystem(deps.db, (tx) =>
      tx
        .select()
        .from(pluginVersions)
        .where(and(eq(pluginVersions.package, b.package), eq(pluginVersions.integrity, b.integrity))),
    );
    if (!old) throw new ApiError(404, "That version is not kept here");
    return keep(c, old.body, b.integrity, b.allow, old.link ?? undefined);
  });

  // Refused while a workspace's draft or published config, or a source, uses one of its modules.
  // B241: what still waits to be sent ends, and the keys saved for its tools go.
  api.delete("/plugins", async (c) => {
    admin(c);
    const pkg = c.req.query("package") ?? "";
    const [row] = await asSystem(deps.db, (tx) => tx.select().from(plugins).where(eq(plugins.package, pkg)));
    if (!row) throw new ApiError(404, `${pkg} is not installed`);
    const names = toolsOf(row).map((m) => m.name);
    const users = await usedBy(names);
    if (users.length)
      throw new ApiError(
        409,
        `${users.map((u) => u.name).join(", ")} still ${users.length === 1 ? "uses" : "use"} ${row.package}. Remove it there first`,
      );
    const now = deps.now();
    const ended = await asSystem(deps.db, async (tx) => {
      await tx.delete(plugins).where(eq(plugins.package, pkg));
      await logged(tx, { at: now, actor: c.get("actor").email, action: "plugin.remove", target: pkg });
      if (!names.length) return 0;
      const gone = await tx
        .update(connections)
        .set({ secrets: encryptSecrets(deps.secretKey, {}), hints: {}, deletedAt: now })
        .where(and(inArray(connections.module, names), isNull(connections.deletedAt)))
        .returning({ workspaceId: connections.workspaceId, name: connections.name });
      for (const g of gone)
        await audit(tx, g.workspaceId, c.get("actor"), now, "connection.remove", g.name, { plugin: pkg });
      const waiting = await tx.execute(sql`
        update deliveries d set status = 'skipped', skip_reason = 'plugin removed', next_at = null, waiting_for = null, updated_at = ${now.toISOString()}
        from config_versions v
        where v.workspace_id = d.workspace_id and v.version = d.config_version and d.path = 'server' and d.status in ('pending', 'retrying')
          and v.body->'destinations'->d.destination->>'module' in (${sql.join(
            names.map((n) => sql`${n}`),
            sql`, `,
          )})`);
      return waiting.rowCount ?? 0;
    });
    loadSoon();
    return c.json({
      package: pkg,
      message: ended ? `Removed. ${ended} waiting ${ended === 1 ? "event" : "events"} won't be sent.` : "Removed.",
    });
  });

  async function linked(url: string): Promise<Buffer> {
    try {
      return await fetchFile(url, deps.fetch ?? fetch);
    } catch (err) {
      if (err instanceof PluginError) throw new ApiError(400, err.message);
      throw err;
    }
  }
  const shown = async (file: Buffer, url?: string) => {
    const { plugin, taken, here } = await opened(file, url);
    return {
      plugin,
      ...(taken && { taken }),
      ...(here && { here: here.version, before: here.modules, allowed: here.allowed }),
    };
  };

  async function installed(pkg: string) {
    const [row] = await asSystem(deps.db, (tx) => tx.select().from(plugins).where(eq(plugins.package, pkg)));
    if (!row) throw new ApiError(404, `${pkg} is not installed`);
    return row;
  }

  // Only what it asks for, and enough for it to do anything.
  function allowable(pkg: string, manifest: Manifest, allow: Permission[]): Permission[] {
    const asks = asksFor(manifest.modules);
    const extra = allow.find((a) => !asks.includes(a));
    if (extra) throw new ApiError(400, `${pkg} doesn't ask for ${extra}`);
    if (!allow.includes("send") && !allow.includes("bring"))
      throw new ApiError(400, "It can do nothing yet. Allow it to send data or to bring data in");
    return asks.filter((a) => allow.includes(a));
  }

  // allow: what the admin turned on for this very version. Nothing carries over from the one before (B287).
  async function keep(c: Context<Env>, file: Buffer, integrity: string | undefined, allow: Permission[], url?: string) {
    const { plugin, taken } = await opened(file, url);
    if (plugin.integrity !== integrity) throw new ApiError(409, "the file is not the one you looked at. Open it again");
    if (taken) throw new ApiError(409, taken);
    const allowed = allowable(plugin.package, plugin.manifest, allow);
    try {
      await tryFile(plugin, file, allowed);
    } catch (err) {
      if (err instanceof PluginError) throw new ApiError(400, err.message);
      throw err;
    }
    const now = deps.now();
    const values = {
      kind: plugin.kind,
      version: plugin.version,
      integrity: plugin.integrity,
      modules: plugin.manifest,
      allowed,
      link: url ?? null,
      newer: null,
      checkedAt: null,
      trouble: null,
      blocked: null,
      installedBy: c.get("actor").email,
      installedAt: now,
    };
    await asSystem(deps.db, async (tx) => {
      const [was] = await tx
        .select()
        .from(plugins)
        .innerJoin(pluginFiles, eq(pluginFiles.package, plugins.package))
        .where(eq(plugins.package, plugin.package))
        .for("update", { of: plugins });
      if (was && was.plugins.integrity !== plugin.integrity) {
        const {
          package: pkg,
          integrity: hash,
          version,
          modules,
          allowed: had,
          link: from,
          installedBy,
          installedAt,
        } = was.plugins;
        const old = {
          version,
          modules,
          allowed: had,
          link: from,
          body: was.plugin_files.body,
          installedBy,
          installedAt,
          replacedAt: now,
        };
        await tx
          .insert(pluginVersions)
          .values({ package: pkg, integrity: hash, ...old })
          .onConflictDoUpdate({ target: [pluginVersions.package, pluginVersions.integrity], set: old });
      }
      await logged(tx, {
        at: now,
        actor: c.get("actor").email,
        action: was ? "plugin.replace" : "plugin.add",
        target: plugin.package,
        detail: { version: plugin.version, allowed, ...(url && { from: url }) },
      });
      await tx
        .insert(plugins)
        .values({ package: plugin.package, ...values })
        .onConflictDoUpdate({ target: plugins.package, set: values });
      await tx
        .insert(pluginFiles)
        .values({ package: plugin.package, body: file })
        .onConflictDoUpdate({ target: pluginFiles.package, set: { body: file } });
      // The one now running isn't an earlier one, and three of those are enough.
      const kept = await tx
        .select({ integrity: pluginVersions.integrity })
        .from(pluginVersions)
        .where(eq(pluginVersions.package, plugin.package))
        .orderBy(desc(pluginVersions.replacedAt));
      const drop = kept
        .filter((k) => k.integrity === plugin.integrity)
        .concat(kept.filter((k) => k.integrity !== plugin.integrity).slice(KEPT))
        .map((k) => k.integrity);
      if (drop.length)
        await tx
          .delete(pluginVersions)
          .where(and(eq(pluginVersions.package, plugin.package), inArray(pluginVersions.integrity, drop)));
    });
    loadSoon();
    return c.json(
      { plugin: { package: plugin.package, version: plugin.version }, message: "Added. It loads in a few seconds." },
      201,
    );
  }

  async function fileIn(c: Context<Env>): Promise<Buffer> {
    const tooBig = new ApiError(400, "A plugin file is at most 5 MB");
    if (Number(c.req.header("content-length") ?? 0) > MOST_BYTES) throw tooBig;
    // Read as it comes, as a length can be left out.
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of c.req.raw.body ?? []) {
      size += part.length;
      if (size > MOST_BYTES) throw tooBig;
      parts.push(part);
    }
    if (!size) throw new ApiError(400, "send the file as the body");
    return Buffer.concat(parts);
  }

  async function opened(
    file: Buffer,
    url?: string,
  ): Promise<{
    plugin: Inspected;
    taken: string | undefined;
    here: { version: string; modules: Manifest; allowed: Permission[] } | undefined;
  }> {
    let plugin: Inspected;
    try {
      plugin = inspectFile(file);
    } catch (err) {
      if (err instanceof PluginError) throw new ApiError(400, err.message);
      throw err;
    }
    const blocked = deps.index?.blocked(plugin.package, plugin.version);
    if (blocked) throw new ApiError(409, `The plugin index blocks ${plugin.package}@${plugin.version}: ${blocked}`);
    // B239: a listed file is the one its entry was written for.
    const listed = deps.index?.entry(plugin.package)?.latest;
    if (url && listed?.url === url && listed.integrity !== plugin.integrity)
      throw new ApiError(
        409,
        "The file at this link is not the one the index lists. Don't add it, and tell its author",
      );
    // A tool file never takes the place of a plugin with code, nor the other way round.
    const [here] = await asSystem(deps.db, (tx) =>
      tx
        .select({ kind: plugins.kind, version: plugins.version, modules: plugins.modules, allowed: plugins.allowed })
        .from(plugins)
        .where(eq(plugins.package, plugin.package)),
    );
    const other = here && (here.kind === "tool") !== (plugin.kind === "tool");
    // What the version here was allowed, so the console can say what this one asks for on top (B287).
    return {
      plugin,
      here: here && { ...here, modules: manifestSchema.parse(here.modules) },
      taken: other ? `There is already another plugin named ${plugin.package}` : undefined,
    };
  }

  // This process picks a change up now, without holding the request. The others do on their next sync.
  function loadSoon() {
    deps.plugins
      ?.sync()
      .catch((err) =>
        process.stderr.write(`plugins not synced: ${err instanceof Error ? err.message : String(err)}\n`),
      );
  }

  // The workspaces whose draft or published config, or a source, uses one of these modules.
  async function usedBy(names: string[]): Promise<{ id: string; name: string }[]> {
    if (!names.length) return [];
    const list = sql.join(
      names.map((n) => sql`${n}`),
      sql`, `,
    );
    const uses = (body: ReturnType<typeof sql>) =>
      sql`exists (select 1 from jsonb_each(coalesce(${body}->'destinations', '{}'::jsonb)) x where x.value->>'module' in (${list}))`;
    const rows = await asSystem(deps.db, (tx) =>
      tx.execute<{ id: string; name: string }>(sql`
        select w.id, w.name from workspaces w
        where exists (select 1 from sources s where s.workspace_id = w.id and s.removed_at is null and s.module in (${list}))
           or exists (select 1 from drafts d where d.workspace_id = w.id and ${uses(sql`d.body`)})
           or exists (select 1 from config_versions v where v.workspace_id = w.id and v.version = (select max(version) from config_versions x where x.workspace_id = w.id) and ${uses(sql`v.body`)})
        order by w.name`),
    );
    return rows.rows;
  }

  return api;
}
