import { cspReports, inWorkspace, receipts } from "@olanva/db";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import { type Deps, authenticate, readJson, tooMany } from "./deps.js";

const receiptsSchema = z.object({
  writeKey: z.string(),
  receipts: z
    .array(
      z.object({
        eventId: z.string().min(1).max(200),
        destination: z.string().min(1).max(63),
        outcome: z.enum(["fired", "failed"]),
        error: z.string().max(500).optional(),
      }),
    )
    .max(500),
  // B133: hosts a destination's part uses that the site's CSP blocked.
  csp: z
    .array(
      z.object({
        destination: z.string().min(1).max(63),
        host: z.string().min(1).max(253),
        directive: z.string().min(1).max(40),
      }),
    )
    .max(50)
    .optional(),
});

export function receiptRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  // What browser parts did on the page (B30). The worker matches them to deliveries.
  app.post("/v1/receipts", async (c) => {
    const parsed = receiptsSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "invalid receipts", issues: parsed.error.issues }, 400);
    const source = await authenticate(deps, c.req.raw, parsed.data.writeKey);
    if (!source || source.type !== "browser") return c.json({ error: "unknown write key" }, 401);
    if (!source.origins.includes(c.req.header("origin") ?? ""))
      return c.json({ error: "origin not allowed for this source" }, 403);
    const over = tooMany(deps, c, source, parsed.data.receipts.length + (parsed.data.csp?.length ?? 0));
    if (over) return over;
    if (parsed.data.receipts.length) {
      const now = deps.now();
      await inWorkspace(db, source.workspaceId, (tx) =>
        tx.insert(receipts).values(
          parsed.data.receipts.map((r) => ({
            workspaceId: source.workspaceId,
            eventId: r.eventId,
            destination: r.destination,
            outcome: r.outcome,
            error: r.error ?? null,
            receivedAt: now,
          })),
        ),
      );
    }
    for (const r of parsed.data.csp ?? []) {
      const now = deps.now();
      await inWorkspace(db, source.workspaceId, (tx) =>
        tx
          .insert(cspReports)
          .values({ workspaceId: source.workspaceId, ...r, lastSeenAt: now })
          .onConflictDoUpdate({
            target: [cspReports.workspaceId, cspReports.destination, cspReports.host, cspReports.directive],
            set: { count: sql`${cspReports.count} + 1`, lastSeenAt: now },
          }),
      );
    }
    return c.json({ ok: true });
  });
}
