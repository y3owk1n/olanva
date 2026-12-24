import type { Action, AuditEntry } from "@olanva/api-types";
import { type Tx, auditLog } from "@olanva/db";
import { and, desc, eq, lt } from "drizzle-orm";
import { Hono } from "hono";
import { csv } from "./accounts.js";
import { answer, type Actor, type Env, need } from "./context.js";

// B125: every edit, publish, rollback, replay and erasure.
export async function audit(
  tx: Tx,
  workspaceId: string,
  actor: Actor,
  at: Date,
  action: Action,
  target: string | null,
  detail?: unknown,
) {
  await tx.insert(auditLog).values({ workspaceId, actor: actor.email, action, target, at, detail: detail ?? null });
}

export function auditRoutes() {
  const w = new Hono<Env>();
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
    return c.json(
      answer<{ entries: AuditEntry[]; next: string | null }>({
        entries: rows,
        next: rows.length === 50 ? String(rows.at(-1)!.id) : null,
      }),
    );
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
  return w;
}
