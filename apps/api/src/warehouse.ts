import type { WarehouseHealth } from "@olanva/api-types";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { warehouseFiles, warehouseState } from "@olanva/db";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";

const range = z
  .object({ from: z.iso.datetime(), to: z.iso.datetime() })
  .refine((r) => r.from < r.to, { error: "from must be before to" });

// B106: a warehouse's loading, and loading an hour range again.
export function warehouseRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/destinations/:name/warehouse", async (c) => {
    const ws = c.get("member").workspaceId;
    const name = c.req.param("name");
    return c.json(
      answer<WarehouseHealth>(
        await c.get("ws")(async (tx) => {
          const [state] = await tx
            .select()
            .from(warehouseState)
            .where(and(eq(warehouseState.workspaceId, ws), eq(warehouseState.destination, name)));
          if (!state) throw new ApiError(404, `${name} has not loaded anything yet`);
          const [f] = (
            await tx.execute<{
              newest: Date | null;
              waiting: number;
              failed: number;
              events: number;
              erased: number;
              blocked: number;
              no_consent: number;
            }>(sql`
            select max(hour) filter (where status = 'done') as newest,
              count(*) filter (where status = 'queued')::int as waiting,
              count(*) filter (where status = 'failed')::int as failed,
              coalesce(sum((report->>'loaded')::int), 0)::int as events,
              coalesce(sum((report->>'erased')::int), 0)::int as erased,
              coalesce(sum((report->>'blocked')::int), 0)::int as blocked,
              coalesce(sum((report->>'noConsent')::int), 0)::int as no_consent
            from ${warehouseFiles} where workspace_id = ${ws} and destination = ${name}`)
          ).rows;
          // The newest file error explains a failed or retrying file.
          const [last] = (
            await tx.execute<{ error: string }>(
              sql`select error from ${warehouseFiles} where workspace_id = ${ws} and destination = ${name} and error is not null order by updated_at desc limit 1`,
            )
          ).rows;
          return {
            newestHour: f!.newest ? new Date(f!.newest).toISOString() : null,
            waiting: f!.waiting,
            failed: f!.failed,
            loaded: {
              events: f!.events + (state.earlier?.loaded ?? 0),
              erased: f!.erased + (state.earlier?.erased ?? 0),
              blocked: f!.blocked + (state.earlier?.blocked ?? 0),
              noConsent: f!.no_consent + (state.earlier?.noConsent ?? 0),
            },
            lastError: last?.error ?? state.lastError ?? null,
          };
        }),
      ),
    );
  });
  w.post("/destinations/:name/warehouse/reload", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const name = c.req.param("name");
    const b = await body(c.req.raw, range);
    const [from, to] = [new Date(b.from), new Date(b.to)];
    const files = await c.get("ws")(async (tx) => {
      const [state] = await tx
        .select()
        .from(warehouseState)
        .where(and(eq(warehouseState.workspaceId, m.workspaceId), eq(warehouseState.destination, name)));
      if (!state) throw new ApiError(404, `${name} has not loaded anything yet`);
      // Hours before the first are listed on the next run.
      if (from < state.since)
        await tx
          .update(warehouseState)
          .set({ since: from, scannedThrough: null })
          .where(and(eq(warehouseState.workspaceId, m.workspaceId), eq(warehouseState.destination, name)));
      const again = await tx
        .update(warehouseFiles)
        .set({ status: "queued", attempts: 0, nextAt: sql`now()`, error: null, updatedAt: sql`now()` })
        // Every hour with any part in the range.
        .where(
          and(
            eq(warehouseFiles.workspaceId, m.workspaceId),
            eq(warehouseFiles.destination, name),
            sql`${warehouseFiles.hour} > ${new Date(from.getTime() - 3_600_000)} and ${warehouseFiles.hour} < ${to}`,
          ),
        )
        .returning({ key: warehouseFiles.key });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "warehouse.reload", name, { from: b.from, to: b.to });
      return again.length;
    });
    return c.json({ files });
  });
  return w;
}
