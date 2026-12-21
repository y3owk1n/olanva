import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { connections, sourceDays, sourceRejections, sources, sourceState, type Tx } from "@fluxwren/db";
import { connectors, type SourceModule } from "@fluxwren/sources";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";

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
export async function connectionFor(tx: Tx, ws: string, module: SourceModule<any>, name: string | undefined): Promise<string> {
  if (!name) throw new ApiError(400, `a ${module.title} source needs a connection with its ${module.secrets.join(", ")}`);
  const [conn] = await tx.select({ module: connections.module }).from(connections).where(and(eq(connections.workspaceId, ws), eq(connections.name, name), isNull(connections.deletedAt)));
  if (!conn || conn.module !== module.name) throw new ApiError(400, `no ${module.title} connection named ${name}`);
  return name;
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
      const [s] = await tx.select().from(sources).where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id)));
      if (!s) return undefined;
      const [state] = await tx.select().from(sourceState).where(eq(sourceState.sourceId, id));
      const days = await tx.select({ day: sourceDays.day, received: sourceDays.received, rejected: sourceDays.rejected, suppressed: sourceDays.suppressed }).from(sourceDays).where(and(eq(sourceDays.sourceId, id), gte(sourceDays.day, since))).orderBy(sourceDays.day);
      const rejections = await tx.select({ reason: sourceRejections.reason, count: sourceRejections.count, lastSeenAt: sourceRejections.lastSeenAt, sample: sourceRejections.sample }).from(sourceRejections).where(eq(sourceRejections.sourceId, id)).orderBy(desc(sourceRejections.lastSeenAt));
      return {
        lastOkAt: state?.lastOkAt ?? null,
        lastError: state?.lastError ? { message: state.lastError, at: state.lastErrorAt } : null,
        ...(connectors[s.module ?? ""]?.kind === "webhook" && deps.collectorUrl && { hookUrl: `${deps.collectorUrl}/v1/hooks/${s.id}` }),
        days,
        rejections,
      };
    });
    if (!view) throw new ApiError(404, "no such source");
    return c.json(view);
  });
  return w;
}
