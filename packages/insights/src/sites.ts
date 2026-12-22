import { and, eq } from "drizzle-orm";
import { sources, type Tx } from "@olanva/db";
import { hostOf } from "./channels.js";

// B329: the business's own sites, by name and without www, as a visit names its own.
export async function sitesOf(tx: Tx, ws: string): Promise<Set<string>> {
  const rows = await tx.select({ origins: sources.origins }).from(sources).where(and(eq(sources.workspaceId, ws), eq(sources.type, "browser")));
  return new Set(rows.flatMap((r) => r.origins).flatMap((o) => hostOf(o) ?? []));
}
