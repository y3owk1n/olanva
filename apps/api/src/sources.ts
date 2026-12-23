import type { SiteCheck, SourceHealth } from "@olanva/api-types";
import { and, desc, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { encryptSecrets, siteOf, type Config } from "@olanva/config";
import { alertRules, connections, sourceDays, sourceRejections, sources, sourceState, type Tx } from "@olanva/db";
import { connectors } from "@olanva/catalogue";
import type { SourceModule } from "@olanva/plugin-kit";
import { draftView, published } from "./drafts.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";

// A connector's settings, with the first problem in words.
export function parseSettings(module: SourceModule<any>, settings: unknown): Record<string, unknown> {
  const r = module.settings.safeParse(settings);
  if (!r.success) {
    const i = r.error.issues[0]!;
    throw new ApiError(400, `${module.title} settings: ${i.path.join(".") || "settings"}: ${i.message}`);
  }
  return r.data as Record<string, unknown>;
}

// The connection a connector reads its secrets from, which must be for the same vendor.
export async function connectionFor(
  tx: Tx,
  ws: string,
  module: SourceModule<any>,
  name: string | undefined,
): Promise<string | null> {
  if (!module.secrets.length) return null;
  if (!name)
    throw new ApiError(400, `a ${module.title} source needs a connection with its ${module.secrets.join(", ")}`);
  const [conn] = await tx
    .select({ module: connections.module })
    .from(connections)
    .where(and(eq(connections.workspaceId, ws), eq(connections.name, name), isNull(connections.deletedAt)));
  if (!conn || conn.module !== module.name) throw new ApiError(400, `no ${module.title} connection named ${name}`);
  return name;
}

// Deletes the key a removed source used, unless a tool still sends with it (B342).
export async function forget(deps: ApiDeps, tx: Tx, ws: string, name: string, configs: Config[]): Promise<void> {
  if (configs.some((c) => Object.values(c.destinations).some((d) => d.connection === name))) return;
  const [other] = await tx
    .select({ id: sources.id })
    .from(sources)
    .where(and(eq(sources.workspaceId, ws), eq(sources.connection, name)));
  if (other) return;
  await tx
    .update(connections)
    .set({ secrets: encryptSecrets(deps.secretKey, {}), hints: {}, deletedAt: deps.now() })
    .where(and(eq(connections.workspaceId, ws), eq(connections.name, name), isNull(connections.deletedAt)));
}

// An event set to be taken from a source, which would wait for nothing without it (B27).
export const waitsFor = (name: string, configs: Config[]): string | null =>
  configs.flatMap((x) => Object.entries(x.plan)).find(([, p]) => p.routeFrom === name)?.[0] ?? null;

// B342: what would change without a source. alone: the sales and leads nothing else has brought in 30
// days. tools: those that take events from nowhere else. onPage: what runs on the last website.
export async function removal(deps: ApiDeps, tx: Tx, s: typeof sources.$inferSelect) {
  const ws = s.workspaceId;
  const since = (days: number) => new Date(deps.now().getTime() - days * 86_400_000).toISOString();
  const [{ config }, draft] = [await published(tx, ws), await draftView(deps, tx, ws)];
  const rest = await tx
    .select()
    .from(sources)
    .where(and(eq(sources.workspaceId, ws), isNull(sources.removedAt), ne(sources.id, s.id)));
  const { rows: day } = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from events where workspace_id = ${ws} and source_id = ${s.id} and received_at > ${since(1)}::timestamptz`,
  );
  const { rows: alone } = await tx.execute<{ name: string }>(sql`
    select name from events where workspace_id = ${ws} and name in ('Order Completed', 'Lead Created', 'Lead Qualified', 'Deal Won') and received_at > ${since(30)}::timestamptz
    group by name having bool_and(source_id = ${s.id}) order by name`);
  const quiet = await tx
    .select({ name: alertRules.name })
    .from(alertRules)
    .where(and(eq(alertRules.workspaceId, ws), eq(alertRules.kind, "silence"), eq(alertRules.source, s.name)))
    .orderBy(alertRules.name);
  // What is left once its own name and sites are gone. A site two websites list is still there.
  const left = new Set(
    rest.flatMap((r) => (r.type === "browser" ? r.origins.map((o) => `site:${siteOf(o)}`) : [`source:${r.name}`])),
  );
  const tools = Object.values(config.destinations).filter(
    (d) => d.enabled && d.from && !d.from.some((f) => left.has(f)),
  );
  return {
    lastDay: day[0]!.n,
    alone: alone.map((r) => r.name),
    alerts: quiet.map((r) => r.name),
    tools: [...new Set(tools.map((d) => deps.catalogue[d.module]?.title ?? d.module))],
    onPage:
      s.type === "browser" && !rest.some((r) => r.type === "browser")
        ? rest.filter((r) => connectors[r.module ?? ""]?.kind === "page").map((r) => r.name)
        : [],
    waits: waitsFor(s.name, [config, draft.config]),
    keyed: s.connection !== null,
  };
}

// Whether a removed source can go on as it was. One with a key can't, as that is gone.
export const canReturn = (s: { type: string; module: string | null }) =>
  s.type !== "connector" || connectors[s.module ?? ""]?.secrets.length === 0;

// Whether a page loads, carries the tag, and reaches the collector the way its source does. Only asked of
// an address the source saved, and only yes or no comes back.
export async function look(
  deps: ApiDeps,
  ws: string,
  s: { writeKey: string; collectHost: string | null },
  url: string,
): Promise<{ loads: boolean; tag: boolean; forward: boolean }> {
  const get = async (at: string) => {
    try {
      const r = await (deps.fetch ?? fetch)(at, {
        redirect: "follow",
        signal: AbortSignal.timeout(5000),
        headers: { accept: "text/html,*/*" },
      });
      return r.ok ? (await r.text()).slice(0, 2_000_000) : undefined;
    } catch {
      return undefined;
    }
  };
  const base = s.collectHost ? `https://${s.collectHost}` : `${new URL(url).origin}/_e`;
  const [page, sdk] = await Promise.all([get(url), get(`${base}/v1/sdk.js?k=${encodeURIComponent(s.writeKey)}`)]);
  return {
    loads: page !== undefined,
    tag: !!page && page.includes("/v1/sdk.js") && page.includes(s.writeKey),
    forward: !!sdk && sdk.includes(ws),
  };
}

// B189: what a connector received and rejected, and when it last worked.
export function sourceRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/sources/:id/health", async (c) => {
    const m = c.get("member");
    need(m, "read");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    const since = new Date(deps.now().getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
    const view = await c.get("ws")(async (tx) => {
      const [s] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id)));
      if (!s) return undefined;
      const [state] = await tx.select().from(sourceState).where(eq(sourceState.sourceId, id));
      const days = await tx
        .select({
          day: sourceDays.day,
          received: sourceDays.received,
          rejected: sourceDays.rejected,
          suppressed: sourceDays.suppressed,
          bots: sourceDays.bots,
          own: sourceDays.own,
        })
        .from(sourceDays)
        .where(and(eq(sourceDays.sourceId, id), gte(sourceDays.day, since)))
        .orderBy(sourceDays.day);
      const rejections = await tx
        .select({
          reason: sourceRejections.reason,
          count: sourceRejections.count,
          lastSeenAt: sourceRejections.lastSeenAt,
          sample: sourceRejections.sample,
        })
        .from(sourceRejections)
        .where(eq(sourceRejections.sourceId, id))
        .orderBy(desc(sourceRejections.lastSeenAt));
      return {
        lastOkAt: state?.lastOkAt ?? null,
        lastError: state?.lastError ? { message: state.lastError, at: state.lastErrorAt } : null,
        ...(connectors[s.module ?? ""]?.kind === "webhook" &&
          deps.collectorUrl && { hookUrl: `${deps.collectorUrl}/v1/hooks/${s.id}` }),
        days,
        rejections,
      };
    });
    if (!view) throw new ApiError(404, "no such source");
    return c.json(answer<SourceHealth>(view));
  });
  // B224: whether each of a website's addresses loads, carries its tag and forwards /_e/ here, or
  // with a collect host, whether that host reaches here (B229).
  // Only the source's saved addresses are fetched, and only yes or no comes back.
  w.post("/sources/:id/check", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    const [s] = await c.get("ws")((tx) =>
      tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id))),
    );
    if (!s) throw new ApiError(404, "no such source");
    if (s.type !== "browser") throw new ApiError(400, "only a website source has a site to check");
    const origins = await Promise.all(
      s.origins.slice(0, 20).map(async (origin) => ({ origin, ...(await look(deps, m.workspaceId, s, origin)) })),
    );
    return c.json(answer<SiteCheck>({ origins }));
  });
  return w;
}
