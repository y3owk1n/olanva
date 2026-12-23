import type { PrivacyRequest } from "@olanva/api-types";
import { and, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { ID_TYPE } from "@olanva/config";
import { privacyRequests } from "@olanva/db";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";

const request = z.object({
  kind: z.enum(["erase", "export"]),
  type: z.string().regex(ID_TYPE, "an identifier type such as email, phone, user_id, anonymous_id or hubspot_id"),
  value: z.string().trim().min(1).max(320),
});

// What a request shows. Never the identifier, which an erasure clears anyway.
const view = (r: typeof privacyRequests.$inferSelect) => ({
  id: r.id,
  kind: r.kind,
  type: r.type,
  status: r.status,
  report: r.report,
  actor: r.actor,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  file: r.file !== null,
});

// B90, B92, B94: queued here, run by the worker. Owners and privacy users only.
export function privacyRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.post("/privacy/requests", async (c) => {
    const m = c.get("member");
    need(m, "erase");
    const b = await body(c.req.raw, request);
    const now = deps.now();
    const [r] = await c.get("ws")(async (tx) => {
      const row = await tx
        .insert(privacyRequests)
        .values({
          workspaceId: m.workspaceId,
          kind: b.kind,
          type: b.type,
          value: b.value,
          actor: c.get("actor").email,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      await audit(tx, m.workspaceId, c.get("actor"), now, `privacy.${b.kind}`, row[0]!.id, { type: b.type });
      return row;
    });
    return c.json({ request: view(r!) }, 202);
  });
  w.get("/privacy/requests", async (c) => {
    const m = c.get("member");
    need(m, "erase");
    // B225: 50 at a time, the time round trip as Postgres text and the id breaking ties.
    const [at, id] = (c.req.query("before") ?? "").split("|");
    const after =
      at && id && /^\d{4}-\d\d-\d\d[ T][\d:.]+([+-]\d\d(:?\d\d)?|Z)?$/.test(at) && z.uuid().safeParse(id).success
        ? sql`(${privacyRequests.createdAt}, ${privacyRequests.id}) < (${at}::timestamptz, ${id}::uuid)`
        : undefined;
    const rows = await c.get("ws")((tx) =>
      tx
        .select({ row: privacyRequests, at: sql<string>`${privacyRequests.createdAt}::text` })
        .from(privacyRequests)
        .where(and(eq(privacyRequests.workspaceId, m.workspaceId), after))
        .orderBy(desc(privacyRequests.createdAt), desc(privacyRequests.id))
        .limit(50),
    );
    const last = rows.at(-1);
    return c.json(
      answer<{ requests: PrivacyRequest[]; next: string | null }>({
        requests: rows.map((r) => view(r.row)),
        next: rows.length === 50 && last ? `${last.at}|${last.row.id}` : null,
      }),
    );
  });
  w.get("/privacy/requests/:id", async (c) => {
    const m = c.get("member");
    need(m, "erase");
    const [r] = await c.get("ws")((tx) =>
      tx
        .select()
        .from(privacyRequests)
        .where(and(eq(privacyRequests.workspaceId, m.workspaceId), eq(privacyRequests.id, c.req.param("id")))),
    );
    if (!r) throw new ApiError(404, "no such request");
    return c.json({ request: view(r) });
  });
  // An export's file, then gone: a file of everything on a person is not left lying about.
  w.get("/privacy/requests/:id/file", async (c) => {
    const m = c.get("member");
    need(m, "erase");
    const now = deps.now();
    const file = await c.get("ws")(async (tx) => {
      const [r] = await tx
        .select()
        .from(privacyRequests)
        .where(and(eq(privacyRequests.workspaceId, m.workspaceId), eq(privacyRequests.id, c.req.param("id"))))
        .for("update");
      if (!r || r.kind !== "export") throw new ApiError(404, "no such export");
      if (r.file === null)
        throw new ApiError(
          409,
          r.status === "done" ? "this export was already downloaded. Ask for it again" : "this export is not ready yet",
        );
      await tx
        .update(privacyRequests)
        .set({ file: null, value: null, updatedAt: now })
        .where(eq(privacyRequests.id, r.id));
      await audit(tx, m.workspaceId, c.get("actor"), now, "privacy.downloaded", r.id);
      return r.file;
    });
    c.header("content-disposition", `attachment; filename="export-${c.req.param("id")}.json"`);
    return c.json(file);
  });
  return w;
}
