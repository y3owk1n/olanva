import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "./index.js";
import { connections } from "./schema/index.js";

// The saved connection of a name, with its sealed keys. One that was deleted is no longer there, and its name
// is never used again (D32).
export async function savedConnection(tx: Tx, ws: string, name: string | null | undefined) {
  if (!name) return undefined;
  const [found] = await tx
    .select()
    .from(connections)
    .where(and(eq(connections.workspaceId, ws), eq(connections.name, name), isNull(connections.deletedAt)));
  return found;
}
