import { type Tx, securityLog } from "@olanva/db";

// What was done to this install, for its admins (B296).
export async function logged(
  tx: Tx,
  e: {
    at: Date;
    actor: string | null;
    action: string;
    target?: string | null;
    ip?: string | undefined;
    detail?: Record<string, unknown> | undefined;
  },
): Promise<void> {
  await tx.insert(securityLog).values({
    at: e.at,
    actor: e.actor,
    action: e.action,
    target: e.target ?? null,
    ip: e.ip ?? null,
    detail: e.detail ?? null,
  });
}
