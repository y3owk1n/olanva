import { catalogue } from "@olanva/catalogue";
import { browserPlan } from "@olanva/config";
import { inWorkspace, receipts } from "@olanva/db";
import { published } from "@olanva/intake";
import { allowedHost } from "@olanva/plugins";
import { sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import { type Deps, authenticate, readJson, tooMany } from "./deps.js";

// B133: the most hosts kept of one destination, as a host under *.x can be made up.
const MOST_HOSTS = 50;

const text = (most: number) =>
  z
    .string()
    .max(most)
    .refine((s) => !s.includes("\0"), "has a character that can't be kept");

const receiptsSchema = z.object({
  writeKey: z.string(),
  receipts: z
    .array(
      z.object({
        eventId: text(200).min(1),
        destination: text(63).min(1),
        outcome: z.enum(["fired", "failed"]),
        error: text(500).optional(),
      }),
    )
    .max(500),
  // B133: hosts a destination's part uses that the site's CSP blocked.
  csp: z
    .array(
      z.object({
        destination: text(63).min(1),
        host: text(253).min(1),
        directive: text(40).min(1),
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
    if (parsed.data.csp?.length) {
      // The key is public, so a report counts only for a host its destination says it uses. The console tells the
      // site's owner to allow it.
      const plan = browserPlan((await published(deps, source.workspaceId)).config, catalogue);
      const ours = parsed.data.csp.filter((r) =>
        plan.some((d) => d.name === r.destination && allowedHost(r.host, d.hosts)),
      );
      const now = deps.now();
      for (const r of ours)
        await inWorkspace(db, source.workspaceId, (tx) =>
          tx.execute(sql`insert into csp_reports (workspace_id, destination, host, directive, last_seen_at)
            select ${source.workspaceId}, ${r.destination}, ${r.host}, ${r.directive}, ${now.toISOString()}::timestamptz
            where exists (select 1 from csp_reports where destination = ${r.destination} and host = ${r.host} and directive = ${r.directive}) or (select count(*) from csp_reports where destination = ${r.destination}) < ${MOST_HOSTS}
            on conflict (workspace_id, destination, host, directive) do update set count = csp_reports.count + 1, last_seen_at = excluded.last_seen_at`),
        );
    }
    return c.json({ ok: true });
  });
}
