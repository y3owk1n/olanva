import { auditLog, type Tx } from "@olanva/db";
import type { Actor } from "./context.js";

// B125: every edit, publish, rollback, replay and erasure.
export async function audit(
  tx: Tx,
  workspaceId: string,
  actor: Actor,
  at: Date,
  action: string,
  target: string | null,
  detail?: unknown,
) {
  await tx.insert(auditLog).values({ workspaceId, actor: actor.email, action, target, at, detail: detail ?? null });
}
