import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { isRange } from "@olanva/cookies";
import { decryptSecrets, encryptSecrets, hint } from "@olanva/config";
import {
  access,
  adCosts,
  alertRules,
  apiKeys,
  asSystem,
  auditLog,
  configVersions,
  connections,
  hashSecret,
  members,
  newApiKey,
  newSecret,
  newWriteKey,
  plugins,
  ROLES,
  sourceRejections,
  sources,
  workspaceGroups,
  workspaces,
} from "@olanva/db";
import { manifestSchema, toolId, toolsOf } from "@olanva/plugins";
import { goalRoutes } from "./goals.js";
import { landingRoutes } from "./landing.js";
import { pageTestRoutes } from "./page-tests.js";
import { leadRoutes } from "./leads.js";
import { linkRoutes } from "./links.js";
import { shareRoutes } from "./shares.js";
import { snippet } from "@olanva/recipes";
import { workspace } from "./actor.js";
import { audit } from "./audit.js";
import { needTool } from "./availability.js";
import { ApiError, need, type Actor, type ApiDeps, type Env } from "./context.js";
import { body } from "./body.js";
import { codeOf } from "./code.js";
import { ends, groupRoutes, hasOwner } from "./groups.js";
import { approve, discard, draftView, publish, published, putDraft, rebase, rollback } from "./drafts.js";
import { insightRoutes } from "./insights.js";
import { observe } from "./observe.js";
import { ruleRoutes, rulesFor, stricter } from "./rules.js";
import { remember } from "./remember.js";
import { overviewRoutes } from "./overview.js";
import { preview } from "./preview.js";
import { testSchema, vendorCheck, vendorTest } from "./vendor-test.js";
import { accountRoutes, csv, logged, owesTwoStep } from "./accounts.js";
import { alertRoutes } from "./alerts.js";
import { partsIn, readSetup, setupRoutes, useSetup } from "./setups.js";
import { peopleRoutes } from "./people.js";
import { profileRoutes } from "./profiles.js";
import { summaryRoutes } from "./summary.js";
import { taggerRoutes } from "./tagger.js";
import { checklistRoutes } from "./checklist.js";
import { adCostRoutes } from "./ad-costs.js";
import { attentionRoutes } from "./attention.js";
import { importRoutes } from "./imports.js";
import { chargesIn, CURRENCY, moneyRoutes, reportIn } from "./money.js";
import { offlineRoutes } from "./offline.js";
import { privacyRoutes } from "./privacy.js";
import { warehouseRoutes } from "./warehouse.js";
import { audienceRoutes } from "./audiences.js";
import { pluginRoutes } from "./plugins.js";
import { canReturn, connectionFor, forget, parseSettings, removal, sourceRoutes, waitsFor } from "./sources.js";
import { connectors } from "@olanva/sources";

const COUNTRY = z
  .string()
  .regex(/^[A-Za-z]{2}$/, "a two letter country code, such as US or GB")
  .transform((c) => c.toUpperCase());

// B229: a subdomain directly under one of the site's own addresses, as collect.shop.com for
// shop.com or www.shop.com. Anything else would set cookies the site never gets.
function collectHost(input: string, origins: string[]): string {
  const host = input.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const sites = origins.map((o) => new URL(o).hostname.replace(/^www\./, ""));
  const base = sites[0] ?? "your-site.com";
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host))
    throw new ApiError(400, `${host || "That"} is not a web address. Use a subdomain such as collect.${base}`);
  if (!sites.includes(host.split(".").slice(1).join(".")))
    throw new ApiError(400, `${host} is not under your site's address. Use a subdomain of it, such as collect.${base}`);
  return host;
}

// Whether a source is the site's consent banner (D71).
const asksConsent = (module: string | null) => {
  const m = connectors[module ?? ""];
  return m?.kind === "page" && !!m.asksConsent;
};

export function routes(deps: ApiDeps) {
  const api = new Hono<Env>();

  api.get("/me", async (c) => {
    const a = c.get("actor");
    const session = a.keyWorkspace ? null : await deps.auth.api.getSession({ headers: c.req.raw.headers });
    // Whether they have a second step, and still have to add one (B298).
    return c.json({
      email: a.email,
      instanceAdmin: a.instanceAdmin,
      mail: deps.mail ?? false,
      twoStep: session?.user.twoFactorEnabled ?? false,
      owesTwoStep: session ? await owesTwoStep(deps.db, session) : false,
    });
  });
  api.route("/", accountRoutes(deps));

  // The plugin a module comes from, and which of the user's workspaces may use it (B245, B142).
  async function installedPlugins(a: Actor) {
    const [rows, mine] = await asSystem(
      deps.db,
      async (tx) =>
        [
          await tx
            .select({
              package: plugins.package,
              modules: plugins.modules,
              integrity: plugins.integrity,
              workspaces: plugins.workspaces,
              enabled: plugins.enabled,
              allowed: plugins.allowed,
            })
            .from(plugins),
          (await tx.select({ id: access.workspaceId }).from(access).where(eq(access.userId, a.userId))).map(
            (m) => m.id,
          ),
        ] as const,
    );
    const from = new Map(rows.flatMap((r) => toolsOf(r).map((m) => [`${m.kind}:${m.name}`, r] as const)));
    const pluginOf = (kind: "destination" | "source", name: string) => {
      const r = from.get(`${kind}:${name}`);
      const entry = r && deps.index?.entryOf(r.package, r.integrity);
      return r
        ? {
            package: r.package,
            code: manifestSchema.parse(r.modules).source ?? entry?.repo ?? null,
            description: entry?.description ?? null,
            workspaces: r.workspaces?.filter((id) => mine.includes(id)) ?? null,
          }
        : null;
    };
    return { rows, pluginOf };
  }

  // What the console offers under Add destination, with each module's settings as JSON Schema.
  // A plugin's module says which plugin, and the index's plugins not yet
  // installed are listed too (B239).
  api.get("/catalogue", async (c) => {
    const { rows, pluginOf } = await installedPlugins(c.get("actor"));
    const installed = new Set(rows.map((r) => r.package));
    return c.json({
      // B242: tools of an installed plugin that isn't running.
      stopped: rows.flatMap((r) =>
        toolsOf(r)
          .filter((m) => !(m.kind === "destination" ? deps.catalogue : connectors)[m.name])
          .map((m) => ({
            kind: m.kind,
            name: m.name,
            title: m.title,
            package: r.package,
            off:
              !r.enabled ||
              !r.allowed.includes(m.kind === "destination" ? "send" : "bring") ||
              (m.kind === "source" && !!m.browser && !r.allowed.includes("script")),
          })),
      ),
      listed: (deps.index?.entries ?? [])
        .filter((e) => e.latest && !installed.has(e.package))
        .flatMap((e) =>
          e.modules.map((m) => ({
            package: e.package,
            kind: m.kind,
            name: toolId(e.package, m.name),
            title: m.title,
            category: m.category ?? "other",
            description: e.description,
            owner: e.owner,
            repo: e.repo,
            latest: e.latest ?? null,
          })),
        ),
      modules: Object.values(deps.catalogue).map((m) => ({
        plugin: pluginOf("destination", m.name),
        code: codeOf("destination", m.name) ?? pluginOf("destination", m.name)?.code ?? null,
        name: m.name,
        title: m.title,
        category: m.category,
        defaultPath: m.defaultPath,
        browser: m.browser === true,
        // The events it counts once from the page and the server both, or null for all of them.
        pairs: m.pairs ?? null,
        secrets: m.secrets,
        sentLabel: m.sentLabel ?? null,
        purposes: m.purposes ?? [],
        testMode: m.testMode ?? null,
        // A vendor with a closed list of event names, which a rule picks from.
        names: m.names ?? null,
        // What the vendor calls the standard events, so the console can say how each arrives.
        arrivesAs: m.purchase && Object.keys(m.purchase.names).length ? m.purchase.names : null,
        // The one event it takes until others are named, as each it gets counts as a conversion (B268).
        onlyNamed: m.onlyNamed ? (m.purchase?.event ?? null) : null,
        guide: m.guide ?? [],
        checks: m.check !== undefined,
        // Takes audiences (D25), or answers trait queries (B113).
        audience: m.audience !== undefined,
        // An engagement tool also takes the events its destination names (B213).
        events: m.audience !== undefined && m.server !== undefined,
        queries: m.warehouse?.query !== undefined,
        settings: z.toJSONSchema(m.settings, { io: "input", unrepresentable: "any" }),
      })),
    });
  });

  // What the console offers under Connect an app (D27).
  api.get("/source-catalogue", async (c) => {
    const { pluginOf } = await installedPlugins(c.get("actor"));
    return c.json({
      connectors: Object.values(connectors).map((m) => ({
        plugin: pluginOf("source", m.name),
        code: codeOf("source", m.name) ?? pluginOf("source", m.name)?.code ?? null,
        name: m.name,
        title: m.title,
        kind: m.kind,
        about: m.about ?? null,
        tryIt: (m.kind === "page" && m.tryIt) || null,
        ownCode: (m.kind === "page" && m.ownCode) || null,
        asksConsent: m.kind === "page" && !!m.asksConsent,
        secrets: m.secrets,
        guide: m.guide ?? [],
        settings: z.toJSONSchema(m.settings, { io: "input", unrepresentable: "any" }),
      })),
    });
  });

  // B142: only the workspaces the user belongs to.
  api.get("/workspaces", async (c) => {
    const a = c.get("actor");
    const [rows, rules] = await asSystem(
      deps.db,
      async (tx) =>
        [
          await tx
            .select({
              id: workspaces.id,
              name: workspaces.name,
              kind: workspaces.kind,
              buyers: workspaces.buyers,
              currency: workspaces.currency,
              approvals: workspaces.approvals,
              role: access.role,
              approver: access.approver,
              group: workspaceGroups.name,
              groupId: workspaces.groupId,
            })
            .from(access)
            .innerJoin(workspaces, eq(workspaces.id, access.workspaceId))
            .leftJoin(workspaceGroups, eq(workspaceGroups.id, workspaces.groupId))
            .where(eq(access.userId, a.userId))
            .orderBy(asc(workspaces.name)),
          await rulesFor(tx),
        ] as const,
    );
    // rules: the least it may ask for, by its company (B312).
    return c.json({
      workspaces: rows
        .filter((w) => !a.keyWorkspace || w.id === a.keyWorkspace)
        .map((w) => ({ ...w, rules: rules.get(w.id)! })),
    });
  });

  api.route("/", pluginRoutes(deps));
  api.route("/", overviewRoutes(deps));
  api.route("/", groupRoutes(deps));
  api.route("/", ruleRoutes(deps));

  api.post("/workspaces", async (c) => {
    const a = c.get("actor");
    if (!a.instanceAdmin) throw new ApiError(403, "only an instance admin creates workspaces");
    // How it sells decides the numbers and words it opens with (B251).
    const { name, kind, buyers, currency, group, ...b } = await body(
      c.req.raw,
      z.object({
        setup: z.unknown().optional(),
        parts: partsIn,
        name: z.string().trim().min(1).max(100),
        kind: z.enum(["shop", "leads", "both"]).default("shop"),
        buyers: z.enum(["people", "companies", "both"]).default("people"),
        currency: CURRENCY.optional(),
        group: z.uuid().optional(),
      }),
    );
    // B292: started from another client's setup. A file that can't be read makes nothing.
    const setup = b.setup === undefined ? undefined : readSetup(b.setup);
    const { left, ...ws } = await asSystem(deps.db, async (tx) => {
      if (group && !(await tx.$count(workspaceGroups, eq(workspaceGroups.id, group))))
        throw new ApiError(404, "no such group");
      const [w] = await tx
        .insert(workspaces)
        .values({ name, kind, buyers, ...(currency && { currency }), ...(group && { groupId: group }) })
        .returning();
      await tx.insert(members).values({ workspaceId: w!.id, userId: a.userId, role: "owner" });
      await logged(tx, { at: deps.now(), actor: a.email, action: "workspace.add", target: name });
      return { ...w!, left: setup ? await useSetup(deps, tx, w!.id, a, setup, b.parts) : [] };
    });
    return c.json({ workspace: ws, left }, 201);
  });

  // Instance admins add users. The password is shown once.
  api.post("/users", async (c) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin adds users");
    const b = await body(c.req.raw, z.object({ email: z.email(), name: z.string().trim().min(1).max(100) }));
    const password = randomBytes(18).toString("base64url");
    // Forward the headers so Better Auth checks the session itself.
    const r = await deps.auth.api.createUser({
      body: { ...b, password, role: "user", data: { emailVerified: true } },
      headers: c.req.raw.headers,
    });
    await asSystem(deps.db, (tx) =>
      logged(tx, { at: deps.now(), actor: c.get("actor").email, action: "account.add", target: r.user.email }),
    );
    return c.json({ user: { id: r.user.id, email: r.user.email }, password }, 201);
  });

  const w = new Hono<Env>();
  w.use("*", workspace(deps));
  if (deps.remember) {
    // An erasure is done by the worker, after the request that asked for it. What was kept from before
    // it still holds the person, so it isn't given out after (B91).
    const { answers, changes } = remember(deps.remember, async (ws) => {
      const [r] = (
        await asSystem(deps.db, (tx) =>
          tx.execute<{ at: string | null }>(
            sql`select max(updated_at)::text as at from privacy_requests where workspace_id = ${ws} and kind = 'erase' and status = 'done'`,
          ),
        )
      ).rows;
      return r?.at ?? "";
    });
    w.use("*", changes);
    for (const page of [
      "performance",
      "breakdown",
      "returning",
      "heard",
      "helped",
      "worth",
      "times",
      "journeys",
      "landing-pages",
      "page-tests",
      "goals",
      "companies",
      "reach",
      "health",
      "matching",
      "event-names",
      "trait-names",
    ])
      w.use(`/${page}`, answers);
  }

  w.get("/draft", async (c) => c.json(await c.get("ws")((tx) => draftView(deps, tx, c.get("member").workspaceId))));
  w.get("/preview", async (c) => c.json(await c.get("ws")((tx) => preview(deps, tx, c.get("member").workspaceId))));
  w.post("/destinations/:name/check", async (c) => {
    need(c.get("member"), "edit");
    return c.json(await c.get("ws")((tx) => vendorCheck(deps, tx, c.get("member").workspaceId, c.req.param("name"))));
  });
  w.post("/destinations/:name/test", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(c.req.raw, testSchema);
    return c.json(
      await c.get("ws")((tx) =>
        vendorTest(deps, tx, c.get("member").workspaceId, c.get("actor"), c.req.param("name"), b),
      ),
    );
  });
  w.put("/draft", async (c) => {
    need(c.get("member"), "edit");
    const { config, revision } = await body(c.req.raw, z.object({ config: z.unknown(), revision: z.number().int() }));
    return c.json(
      await c.get("ws")((tx) => putDraft(deps, tx, c.get("member").workspaceId, c.get("actor"), config, revision)),
    );
  });
  w.post("/draft/discard", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(
      c.req.raw,
      z.object({ items: z.array(z.string()).min(1).optional(), revision: z.number().int() }),
    );
    return c.json(await c.get("ws")((tx) => discard(deps, tx, c.get("member").workspaceId, c.get("actor"), b)));
  });
  w.post("/draft/rebase", async (c) => {
    need(c.get("member"), "edit");
    return c.json(await c.get("ws")((tx) => rebase(deps, tx, c.get("member").workspaceId, c.get("actor"))));
  });
  w.post("/approvals", async (c) => {
    const m = c.get("member");
    if (!m.approver || !["owner", "marketer"].includes(m.role))
      throw new ApiError(403, "you do not have the approver permission");
    const { items } = await body(c.req.raw, z.object({ items: z.record(z.string(), z.string()) }));
    return c.json(await c.get("ws")((tx) => approve(deps, tx, m.workspaceId, c.get("actor"), items)));
  });
  w.post("/publish", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(
      c.req.raw,
      z.object({ items: z.array(z.string()).optional(), note: z.string().max(500).optional() }),
    );
    return c.json(await c.get("ws")((tx) => publish(deps, tx, c.get("member").workspaceId, c.get("actor"), b)));
  });
  w.post("/rollback", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(c.req.raw, z.object({ version: z.number().int(), reason: z.string().trim().min(1).max(500) }));
    return c.json(await c.get("ws")((tx) => rollback(deps, tx, c.get("member").workspaceId, c.get("actor"), b)));
  });
  w.get("/versions", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          version: configVersions.version,
          kind: configVersions.kind,
          author: configVersions.author,
          publishedAt: configVersions.publishedAt,
          changes: configVersions.changes,
          note: configVersions.note,
        })
        .from(configVersions)
        .where(eq(configVersions.workspaceId, c.get("member").workspaceId))
        .orderBy(desc(configVersions.version)),
    );
    return c.json({ versions: rows });
  });
  w.get("/versions/:n", async (c) => {
    const [v] = await c.get("ws")((tx) =>
      tx
        .select()
        .from(configVersions)
        .where(
          and(
            eq(configVersions.workspaceId, c.get("member").workspaceId),
            eq(configVersions.version, Number(c.req.param("n"))),
          ),
        ),
    );
    if (!v) throw new ApiError(404, "no such version");
    return c.json({ version: v });
  });

  w.put("/settings", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z
        .object({
          name: z.string().trim().min(1).max(100).optional(),
          approvals: z.enum(["off", "all", "protected"]).optional(),
          kind: z.enum(["shop", "leads", "both"]).optional(),
          buyers: z.enum(["people", "companies", "both"]).optional(),
          currency: CURRENCY.optional(),
          margin: z.number().min(1).max(100).nullable().optional(),
        })
        .refine((s) => Object.keys(s).length > 0, { message: "nothing to change" }),
    );
    await c.get("ws")(async (tx) => {
      const { currency, margin, ...given } = b;
      const rest = { ...given, ...(margin !== undefined && { margin: margin === null ? null : String(margin) }) };
      const least = (await rulesFor(tx, m.workspaceId)).get(m.workspaceId)!.approvals;
      if (rest.approvals && stricter(rest.approvals, least) !== rest.approvals)
        throw new ApiError(
          409,
          `Your company asks for approval ${least === "all" ? "of every change" : "for ad platforms, conversion events and consent"}, so it can't ask for less here`,
        );
      if (currency) await reportIn(tx, m.workspaceId, currency);
      if (Object.keys(rest).length) await tx.update(workspaces).set(rest).where(eq(workspaces.id, m.workspaceId));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "settings", null, b);
    });
    return c.json(b);
  });

  w.get("/members", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx.execute<{
        user_id: string;
        email: string;
        name: string;
        role: string;
        approver: boolean;
        until: string | null;
        group: string | null;
        directory: boolean;
      }>(
        sql`select m.user_id, u.email, u.name, m.role, m.approver, case when not m.by_directory then m.until end as until, m.by_directory as directory, g.name as "group" from access m join auth."user" u on u.id = m.user_id left join workspace_groups g on g.id = m.group_id where m.workspace_id = ${c.get("member").workspaceId} order by u.email`,
      ),
    );
    return c.json({
      members: rows.rows.map((r) => ({
        userId: r.user_id,
        email: r.email,
        name: r.name,
        role: r.role,
        approver: r.approver,
        until: r.until && new Date(r.until).toISOString(),
        group: r.group,
        directory: r.directory,
      })),
    });
  });
  w.put("/members", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z.object({
        email: z.email(),
        role: z.enum(ROLES),
        approver: z.boolean().default(false),
        until: z.iso.datetime({ offset: true }).nullable().default(null),
      }),
    );
    const until = ends(b.until, deps.now());
    const found = await c.get("ws")((tx) =>
      tx.execute<{ id: string }>(sql`select id from auth."user" where lower(email) = lower(${b.email})`),
    );
    const userId = found.rows[0]?.id;
    if (!userId) throw new ApiError(404, `no user with the email ${b.email}. An instance admin adds users first`);
    const approver = b.approver && (b.role === "owner" || b.role === "marketer");
    await c.get("ws")(async (tx) => {
      // A group's owner is one in all of it, so a role here would do nothing.
      const [through] = await tx
        .select({ name: workspaceGroups.name })
        .from(access)
        .innerJoin(workspaceGroups, eq(workspaceGroups.id, access.groupId))
        .where(and(eq(access.workspaceId, m.workspaceId), eq(access.userId, userId), eq(access.role, "owner")));
      if (through) throw new ApiError(409, `${b.email} is an owner through ${through.name}. Change it there`);
      await tx
        .insert(members)
        .values({ workspaceId: m.workspaceId, userId, role: b.role, approver, until })
        .onConflictDoUpdate({ target: [members.workspaceId, members.userId], set: { role: b.role, approver, until } });
      await hasOwner(tx, [m.workspaceId]);
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "member.set", b.email, {
        role: b.role,
        approver,
        ...(until && { until }),
      });
    });
    return c.json({ userId, role: b.role, approver, until });
  });
  w.delete("/members/:userId", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    await c.get("ws")(async (tx) => {
      await tx
        .delete(members)
        .where(and(eq(members.workspaceId, m.workspaceId), eq(members.userId, c.req.param("userId"))));
      await hasOwner(tx, [m.workspaceId]);
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "member.remove", c.req.param("userId"));
    });
    return c.body(null, 204);
  });

  // B124: secrets go in, only their last four characters come out.
  // Connections are write-once (D32). A new secret goes in a new connection that the
  // draft points at, so it is approved and published like any other change.
  w.get("/connections", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          name: connections.name,
          module: connections.module,
          hints: connections.hints,
          updatedBy: connections.updatedBy,
          updatedAt: connections.updatedAt,
        })
        .from(connections)
        .where(and(eq(connections.workspaceId, c.get("member").workspaceId), isNull(connections.deletedAt)))
        .orderBy(asc(connections.name)),
    );
    return c.json({ connections: rows });
  });
  w.put("/connections/:name", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const name = c.req.param("name");
    if (!/^[a-z][a-z0-9_-]{0,62}$/.test(name))
      throw new ApiError(400, "a connection name is lowercase letters, digits, - and _");
    const b = await body(
      c.req.raw,
      z.object({
        module: z.string(),
        secrets: z.record(z.string(), z.string().min(1)),
        copyFrom: z.string().optional(),
      }),
    );
    // A vendor that is both a destination and a source (a CRM) has one connection for both.
    const [dest, src] = [deps.catalogue[b.module], connectors[b.module]];
    const module = dest ?? src;
    if (!module) throw new ApiError(400, `no module named ${b.module}`);
    const allowed = [...(dest?.secrets ?? []), ...(src?.secrets ?? [])];
    for (const k of Object.keys(b.secrets))
      if (!allowed.includes(k)) throw new ApiError(400, `${module.title} has no secret named ${k}`);
    const now = deps.now();
    const hints = await c.get("ws")(async (tx) => {
      await needTool(tx, m.workspaceId, b.module);
      const [taken] = await tx
        .select({ deletedAt: connections.deletedAt })
        .from(connections)
        .where(and(eq(connections.workspaceId, m.workspaceId), eq(connections.name, name)));
      if (taken?.deletedAt)
        throw new ApiError(
          409,
          `a connection named ${name} was deleted, and a name is never used twice. Pick a new name`,
        );
      if (taken)
        throw new ApiError(
          409,
          `a connection named ${name} exists, and a saved connection never changes. Save the new secret under a new name and point the draft at it`,
        );
      let secrets = b.secrets;
      if (b.copyFrom) {
        const [from] = await tx
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.workspaceId, m.workspaceId),
              eq(connections.name, b.copyFrom),
              isNull(connections.deletedAt),
            ),
          );
        if (!from || from.module !== b.module)
          throw new ApiError(400, `no ${module.title} connection named ${b.copyFrom}`);
        secrets = { ...decryptSecrets(deps.secretKey, from.secrets), ...b.secrets };
      }
      const hints = Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, hint(v)]));
      const values = {
        module: b.module,
        secrets: encryptSecrets(deps.secretKey, secrets),
        hints,
        updatedBy: c.get("actor").email,
        updatedAt: now,
      };
      await tx.insert(connections).values({ workspaceId: m.workspaceId, name, ...values });
      await audit(tx, m.workspaceId, c.get("actor"), now, "connection.set", name, {
        module: b.module,
        keys: Object.keys(b.secrets),
        ...(b.copyFrom ? { copyFrom: b.copyFrom } : {}),
      });
      return hints;
    });
    return c.json({ name, module: b.module, hints });
  });
  w.delete("/connections/:name", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    await c.get("ws")(async (tx) => {
      // In use now or about to be. An older version that needs it can no longer be rolled back to.
      const { config } = await published(tx, m.workspaceId);
      const draft = await draftView(deps, tx, m.workspaceId);
      const user = [...Object.entries(config.destinations), ...Object.entries(draft.config.destinations)].find(
        ([, d]) => d.connection === c.req.param("name"),
      );
      if (user) throw new ApiError(409, `the destination ${user[0]} uses ${c.req.param("name")}`);
      const [source] = await tx
        .select({ name: sources.name })
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.connection, c.req.param("name"))));
      if (source) throw new ApiError(409, `the source ${source.name} uses ${c.req.param("name")}`);
      await tx
        .update(connections)
        .set({ secrets: encryptSecrets(deps.secretKey, {}), hints: {}, deletedAt: deps.now() })
        .where(
          and(
            eq(connections.workspaceId, m.workspaceId),
            eq(connections.name, c.req.param("name")),
            isNull(connections.deletedAt),
          ),
        );
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "connection.remove", c.req.param("name"));
    });
    return c.body(null, 204);
  });

  w.get("/sources", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          id: sources.id,
          name: sources.name,
          type: sources.type,
          writeKey: sources.writeKey,
          origins: sources.origins,
          auth: sources.auth,
          country: sources.country,
          currency: sources.currency,
          collectHost: sources.collectHost,
          ignore: sources.ignore,
          module: sources.module,
          connection: sources.connection,
          settings: sources.settings,
          apart: sources.apart,
          pausedAt: sources.pausedAt,
        })
        .from(sources)
        .where(and(eq(sources.workspaceId, c.get("member").workspaceId), isNull(sources.removedAt)))
        .orderBy(asc(sources.name)),
    );
    // B224: when each last sent something, and how much in the last day. Bounded to a week so it reads the time index.
    const now = deps.now();
    const seen = await c.get("ws")((tx) =>
      tx.execute<{ source_id: string; at: string; day: number }>(
        sql`select source_id, max(received_at) as at, (count(*) filter (where received_at > ${new Date(now.getTime() - 86_400_000).toISOString()}))::int as day
            from events where workspace_id = ${c.get("member").workspaceId} and received_at > ${new Date(now.getTime() - 7 * 86_400_000).toISOString()} group by source_id`,
      ),
    );
    const by = new Map(seen.rows.map((r) => [r.source_id, r]));
    // Whether a source quiet this week has ever sent, read from the (workspace, source, event) index.
    const ever = await c.get("ws")((tx) =>
      tx.execute<{ id: string; sent: boolean }>(
        sql`select s.id, exists (select 1 from events e where e.workspace_id = s.workspace_id and e.source_id = s.id) as sent from sources s where s.workspace_id = ${c.get("member").workspaceId}`,
      ),
    );
    const sent = new Set(ever.rows.filter((r) => r.sent).map((r) => r.id));
    // An ad account sends no events. It shows what it cost, and how the last read went (B257).
    const costs = new Map(
      (
        await c.get("ws")((tx) =>
          tx.execute<{
            id: string;
            spend: number | null;
            currency: string | null;
            at: string | null;
            error: string | null;
          }>(sql`
            select s.id, st.last_ok_at as at, st.last_error as error, a.spend, a.currency from sources s left join source_state st on st.source_id = s.id
            left join lateral (select currency, sum(spend)::float8 as spend from ad_costs a where a.source_id = s.id and a.day > ${new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10)}::date group by currency order by 2 desc limit 1) a on true
            where s.workspace_id = ${c.get("member").workspaceId}`),
        )
      ).rows.map((r) => [r.id, r]),
    );
    // What a page source tracked is the website's, so it is counted apart (B340).
    const heard = new Map(
      (
        await c.get("ws")((tx) =>
          tx.execute<{ id: string; at: string | null; n: number }>(sql`
            select s.id, st.last_ok_at as at, coalesce((select sum(d.received) from source_days d where d.source_id = s.id and d.day > ${new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10)}::date), 0)::int as n
            from sources s left join source_state st on st.source_id = s.id where s.workspace_id = ${c.get("member").workspaceId} and s.type = 'connector'`),
        )
      ).rows.map((r) => [r.id, r]),
    );
    // A website's collector address is what its collect host's DNS points at (B229).
    const collector = deps.collectorUrl ? new URL(deps.collectorUrl).hostname : null;
    const removed = await c.get("ws")((tx) =>
      tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, c.get("member").workspaceId), isNotNull(sources.removedAt)))
        .orderBy(desc(sources.removedAt)),
    );
    return c.json({
      removed: removed.map((s) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        module: s.module,
        removedAt: s.removedAt,
        canReturn: canReturn(s),
      })),
      sources: rows.map((s) => ({
        ...s,
        lastEventAt: by.has(s.id) ? new Date(by.get(s.id)!.at).toISOString() : null,
        lastDay: by.get(s.id)?.day ?? 0,
        everSent: sent.has(s.id),
        tag: s.type === "browser" ? snippet(s.writeKey, s.collectHost ? `https://${s.collectHost}` : undefined) : null,
        ...(s.type === "browser" && { collector }),
        ...(asksConsent(s.module) && { asks: true }),
        ...(connectors[s.module ?? ""]?.kind === "page" && {
          page: {
            month: heard.get(s.id)?.n ?? 0,
            at: heard.get(s.id)?.at ? new Date(heard.get(s.id)!.at!).toISOString() : null,
          },
        }),
        ...((connectors[s.module ?? ""]?.kind === "costs" || costs.get(s.id)?.spend) && {
          cost: {
            spend: costs.get(s.id)?.spend ?? null,
            currency: costs.get(s.id)?.currency ?? null,
            readAt: costs.get(s.id)?.at ? new Date(costs.get(s.id)!.at!).toISOString() : null,
            error: costs.get(s.id)?.error ?? null,
          },
        }),
      })),
    });
  });
  w.post("/sources", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z.object({
        name: z.string().trim().min(1).max(100),
        type: z.enum(["browser", "server", "connector"]),
        origins: z.array(z.url()).default([]),
        auth: z.enum(["secret", "writeKey"]).default("secret"),
        country: COUNTRY.optional(),
        currency: CURRENCY.optional(),
        // A connector (D27): its module, the connection with its secrets, and its settings.
        module: z.string().optional(),
        connection: z.string().optional(),
        settings: z.record(z.string(), z.unknown()).default({}),
      }),
    );
    if (b.type === "browser" && b.origins.length === 0)
      throw new ApiError(400, "a browser source needs the origins of its sites");
    const connector = b.type === "connector" ? connectors[b.module ?? ""] : undefined;
    if (b.type === "connector" && !connector) throw new ApiError(400, `${b.module} is not a source here. See Tools`);
    const settings = connector ? parseSettings(connector, b.settings) : {};
    const writeKey = newWriteKey();
    const secret = b.type === "server" && b.auth === "secret" ? newSecret() : undefined;
    const [s] = await c.get("ws")(async (tx) => {
      if (connector) await needTool(tx, m.workspaceId, connector.name);
      // Rules and alerts name a source, so a name is one source's.
      const [taken] = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, b.name), isNull(sources.removedAt)));
      if (taken) throw new ApiError(409, `there is already a source called ${b.name}. Pick another name`);
      // B344: beside one that is still connected it is another account. After one was removed it is the
      // same one connected again, so it goes on with the same ids. The name is one source's, so apart is too.
      const [other] = connector?.ownIds?.length
        ? await tx
            .select({ id: sources.id })
            .from(sources)
            .where(
              and(
                eq(sources.workspaceId, m.workspaceId),
                eq(sources.module, connector.name),
                isNull(sources.removedAt),
              ),
            )
            .limit(1)
        : [];
      const apart = other ? b.name : null;
      const r = await tx
        .insert(sources)
        .values({
          workspaceId: m.workspaceId,
          name: b.name,
          type: b.type,
          writeKey,
          origins: b.origins.map((o) => new URL(o).origin),
          auth: b.auth,
          country: b.country ?? null,
          currency: b.currency ?? null,
          secretHash: secret ? hashSecret(secret) : null,
          apart,
          ...(connector && {
            module: connector.name,
            connection:
              connector.kind === "page" ? null : await connectionFor(tx, m.workspaceId, connector, b.connection),
            settings,
          }),
        })
        .returning({ id: sources.id });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.create", b.name, { type: b.type });
      // The vendor is told the address here. If it won't have it, the source isn't made, and what it said is shown.
      if (connector?.kind === "webhook" && connector.subscribe) {
        if (!deps.collectorUrl)
          throw new ApiError(
            400,
            `${connector.title} has to be told this Olanva's address, and it doesn't know its own. Ask whoever runs it to set OLANVA_COLLECTOR_URL`,
          );
        const [conn] = await tx
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.workspaceId, m.workspaceId),
              eq(connections.name, b.connection ?? ""),
              isNull(connections.deletedAt),
            ),
          );
        try {
          await connector.subscribe({
            url: `${deps.collectorUrl.replace(/\/$/, "")}/v1/hooks/${r[0]!.id}`,
            settings: settings as never,
            secrets: conn ? decryptSecrets(deps.secretKey, conn.secrets) : {},
            fetch: deps.fetch ?? fetch,
          });
        } catch (err) {
          throw new ApiError(400, err instanceof Error ? err.message : String(err));
        }
      }
      return r;
    });
    return c.json({ source: { id: s!.id, name: b.name, type: b.type, writeKey, ...(secret ? { secret } : {}) } }, 201);
  });

  // B45: the country phone numbers from this source are read in when an event names none. A
  // connector's connection and settings change here too, at once (B123).
  w.patch("/sources/:id", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z.object({
        origins: z
          .array(z.url({ protocol: /^https?$/ }))
          .min(1, "a website needs at least one address")
          .max(50)
          .optional(),
        country: COUNTRY.nullable().optional(),
        currency: CURRENCY.nullable().optional(),
        collectHost: z.string().trim().toLowerCase().max(253).nullable().optional(),
        ignore: z
          .array(z.string().trim().refine(isRange, "an address such as 203.0.113.7, or a range such as 203.0.113.0/24"))
          .max(100)
          .optional(),
        connection: z.string().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        paused: z.boolean().optional(),
      }),
    );
    if (!z.uuid().safeParse(c.req.param("id")).success) throw new ApiError(404, "no such source");
    const [s] = await c.get("ws")(async (tx) => {
      const [cur] = await tx
        .select()
        .from(sources)
        .where(
          and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, c.req.param("id")), isNull(sources.removedAt)),
        );
      if (!cur) return [];
      const connector = connectors[cur.module ?? ""];
      if (!connector && (b.connection !== undefined || b.settings !== undefined))
        throw new ApiError(400, "only a connector source has a connection or settings");
      if (b.origins && cur.type !== "browser") throw new ApiError(400, "only a website source has addresses");
      const origins = b.origins && [...new Set(b.origins.map((o) => new URL(o).origin))];
      if (b.paused && cur.module === "csv")
        throw new ApiError(400, "nothing is connected here, so there is nothing to pause");
      if (b.ignore && cur.type !== "browser") throw new ApiError(400, "only a website source leaves out addresses");
      if (b.collectHost && cur.type !== "browser") throw new ApiError(400, "only a website source has a collect host");
      const set = {
        ...(origins && { origins }),
        ...(b.country !== undefined && { country: b.country }),
        ...(b.currency !== undefined && { currency: b.currency }),
        ...(b.ignore && { ignore: [...new Set(b.ignore)] }),
        ...(b.paused !== undefined &&
          b.paused !== (cur.pausedAt !== null) &&
          (b.paused ? { pausedAt: deps.now() } : { pausedAt: null, resumedAt: deps.now() })),
        ...(b.collectHost !== undefined && {
          collectHost: b.collectHost && collectHost(b.collectHost, origins ?? cur.origins),
        }),
        ...(connector &&
          b.connection !== undefined && {
            connection: await connectionFor(tx, m.workspaceId, connector, b.connection),
          }),
        ...(connector && b.settings !== undefined && { settings: parseSettings(connector, b.settings) }),
      };
      if (Object.keys(set).length === 0) return [cur];
      if (b.currency && !cur.currency) await chargesIn(tx, m.workspaceId, cur.id, b.currency);
      // Across workspaces, which this one's rows can't see.
      const taken = set.collectHost
        ? await asSystem(deps.db, (sys) =>
            sys.execute(sql`select 1 from sources where collect_host = ${set.collectHost} and id <> ${cur.id}`),
          )
        : { rows: [] };
      if (taken.rows.length) throw new ApiError(409, `another source already collects on ${set.collectHost}`);
      const r = await tx.update(sources).set(set).where(eq(sources.id, cur.id)).returning();
      // On the list now, so it is no longer turned away (B276).
      for (const o of origins ?? [])
        await tx
          .delete(sourceRejections)
          .where(and(eq(sourceRejections.sourceId, cur.id), eq(sourceRejections.reason, `site ${o}`)));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.update", cur.name, b);
      return r;
    });
    if (!s) throw new ApiError(404, "no such source");
    return c.json({
      origins: s.origins,
      country: s.country,
      currency: s.currency,
      collectHost: s.collectHost,
      ignore: s.ignore,
      connection: s.connection,
      settings: s.settings,
    });
  });
  // B342: what would change, said before it does.
  w.get("/sources/:id/removal", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    return c.json(
      await c.get("ws")(async (tx) => {
        const [cur] = await tx
          .select()
          .from(sources)
          .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id), isNull(sources.removedAt)));
        if (!cur) throw new ApiError(404, "no such source");
        return removal(deps, tx, cur);
      }),
    );
  });

  // B342: nothing comes in from it any more. What it brought stays, as reports are made of it.
  w.delete("/sources/:id", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    const { costs } = z.object({ costs: z.enum(["keep", "remove"]).catch("keep") }).parse(c.req.query());
    await c.get("ws")(async (tx) => {
      const [cur] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id), isNull(sources.removedAt)))
        .for("update");
      if (!cur) throw new ApiError(404, "no such source");
      if (cur.module === "csv")
        throw new ApiError(400, "nothing is connected here, as this is what a file or a person brought in");
      // An event told to wait for this source's copy would wait for nothing.
      const { config } = await published(tx, m.workspaceId);
      const draft = await draftView(deps, tx, m.workspaceId);
      const waits = waitsFor(cur.name, [config, draft.config]);
      if (waits)
        throw new ApiError(
          409,
          `${waits} is taken from ${cur.name}. Pick another source for it under Tracking and publish, then remove this one`,
        );
      await tx
        .update(sources)
        .set({ removedAt: deps.now(), connection: null, collectHost: null })
        .where(eq(sources.id, id));
      if (cur.connection) await forget(deps, tx, m.workspaceId, cur.connection, [config, draft.config]);
      await tx
        .delete(alertRules)
        .where(
          and(
            eq(alertRules.workspaceId, m.workspaceId),
            eq(alertRules.kind, "silence"),
            eq(alertRules.source, cur.name),
          ),
        );
      if (costs === "remove")
        await tx.delete(adCosts).where(and(eq(adCosts.workspaceId, m.workspaceId), eq(adCosts.sourceId, id)));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.remove", cur.name, { costs });
    });
    return c.body(null, 204);
  });

  // B342: put back as it was. One that needed a key is connected anew, as its key is gone.
  w.post("/sources/:id/back", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    await c.get("ws")(async (tx) => {
      const [cur] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id), isNotNull(sources.removedAt)))
        .for("update");
      if (!cur) throw new ApiError(404, "no such removed source");
      if (!canReturn(cur))
        throw new ApiError(409, `the key ${cur.name} used was deleted with it. Connect it again as a new source`);
      const [taken] = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, cur.name), isNull(sources.removedAt)));
      if (taken) throw new ApiError(409, `another source is called ${cur.name} now`);
      await tx
        .update(sources)
        .set({ removedAt: null, pausedAt: null, resumedAt: deps.now() })
        .where(eq(sources.id, id));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.back", cur.name);
    });
    return c.body(null, 204);
  });

  // An API key acts as its user, with their role in this workspace.
  w.get("/keys", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          last4: apiKeys.last4,
          reports: apiKeys.reports,
          createdAt: apiKeys.createdAt,
          lastUsedAt: apiKeys.lastUsedAt,
        })
        .from(apiKeys)
        .where(and(eq(apiKeys.workspaceId, c.get("member").workspaceId), eq(apiKeys.userId, c.get("actor").userId)))
        .orderBy(desc(apiKeys.createdAt)),
    );
    return c.json({ keys: rows });
  });
  w.post("/keys", async (c) => {
    const m = c.get("member");
    const { name, reports } = await body(
      c.req.raw,
      z.object({ name: z.string().trim().min(1).max(100), reports: z.boolean().default(false) }),
    );
    const key = newApiKey();
    const [k] = await c.get("ws")((tx) =>
      tx
        .insert(apiKeys)
        .values({
          workspaceId: m.workspaceId,
          userId: c.get("actor").userId,
          name,
          reports,
          hash: hashSecret(key),
          last4: hint(key),
          createdAt: deps.now(),
        })
        .returning({ id: apiKeys.id }),
    );
    return c.json({ id: k!.id, name, key }, 201);
  });
  w.delete("/keys/:id", async (c) => {
    await c.get("ws")((tx) =>
      tx.delete(apiKeys).where(and(eq(apiKeys.id, c.req.param("id")), eq(apiKeys.userId, c.get("actor").userId))),
    );
    return c.body(null, 204);
  });

  // B225: 50 at a time, newest first. before continues from a page's next.
  w.get("/audit", async (c) => {
    const before = Number(c.req.query("before"));
    const rows = await c.get("ws")((tx) =>
      tx
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.workspaceId, c.get("member").workspaceId),
            Number.isSafeInteger(before) && before > 0 ? lt(auditLog.id, before) : undefined,
          ),
        )
        .orderBy(desc(auditLog.id))
        .limit(50),
    );
    return c.json({ entries: rows, next: rows.length === 50 ? String(rows.at(-1)!.id) : null });
  });
  // B300: all of it, for the company's own records.
  w.get("/audit.csv", async (c) => {
    need(c.get("member"), "manage");
    const rows = await c.get("ws")((tx) =>
      tx
        .select()
        .from(auditLog)
        .where(eq(auditLog.workspaceId, c.get("member").workspaceId))
        .orderBy(desc(auditLog.id))
        .limit(100_000),
    );
    return csv(
      c,
      "history",
      ["at", "who", "action", "about", "detail"],
      rows.map((r) => [r.at.toISOString(), r.actor, r.action, r.target, r.detail]),
    );
  });

  w.route("/", observe(deps));
  w.route("/", insightRoutes(deps));
  w.route("/", summaryRoutes(deps));
  w.route("/", alertRoutes(deps));
  w.route("/", setupRoutes(deps));
  w.route("/", checklistRoutes(deps));
  w.route("/", taggerRoutes(deps));
  w.route("/", profileRoutes(deps));
  w.route("/", peopleRoutes(deps));
  w.route("/", sourceRoutes(deps));
  w.route("/", importRoutes(deps));
  w.route("/", offlineRoutes(deps));
  w.route("/", adCostRoutes(deps));
  w.route("/", attentionRoutes(deps));
  w.route("/", moneyRoutes(deps));
  w.route("/", privacyRoutes(deps));
  w.route("/", warehouseRoutes(deps));
  w.route("/", audienceRoutes(deps));
  w.route("/", shareRoutes(deps));
  w.route("/", linkRoutes(deps));
  w.route("/", landingRoutes(deps));
  w.route("/", leadRoutes(deps));
  w.route("/", pageTestRoutes(deps));
  w.route("/", goalRoutes(deps));
  api.route("/w/:ws", w);
  return api;
}
