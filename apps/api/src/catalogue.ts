// The tools a workspace can add, and what each needs.
import type { Connector, JsonSchema, Listed, Module, StoppedTool } from "@olanva/api-types";
import { answer } from "./context.js";
import { connectors } from "@olanva/catalogue";
import { access, asSystem, plugins } from "@olanva/db";
import { manifestSchema, toolId, toolsOf } from "@olanva/plugins";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { codeOf } from "./code.js";
import type { Actor, ApiDeps, Env } from "./context.js";

export function catalogueRoutes(deps: ApiDeps) {
  const r = new Hono<Env>();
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
  r.get("/catalogue", async (c) => {
    const { rows, pluginOf } = await installedPlugins(c.get("actor"));
    const installed = new Set(rows.map((r) => r.package));
    return c.json(
      answer<{ modules: Module[]; listed: Listed[]; stopped: StoppedTool[] }>({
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
          settings: z.toJSONSchema(m.settings, { io: "input", unrepresentable: "any" }) as JsonSchema,
        })),
      }),
    );
  });

  // What the console offers under Connect an app (D27).
  r.get("/source-catalogue", async (c) => {
    const { pluginOf } = await installedPlugins(c.get("actor"));
    return c.json(
      answer<{ connectors: Connector[] }>({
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
          settings: z.toJSONSchema(m.settings, { io: "input", unrepresentable: "any" }) as JsonSchema,
        })),
      }),
    );
  });
  return r;
}
