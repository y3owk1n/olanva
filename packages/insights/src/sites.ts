import { and, eq } from "drizzle-orm";
import { sources, type Tx } from "@olanva/db";
import { hostOf } from "./channels.js";

// B329: the business's own sites, by name and without www, as a visit names its own.
export const sitesOf = async (tx: Tx, ws: string): Promise<Set<string>> => new Set((await homesOf(tx, ws)).keys());

// Each with an address it is at, the secure one where there are two.
export async function homesOf(tx: Tx, ws: string): Promise<Map<string, string>> {
  const rows = await tx
    .select({ origins: sources.origins })
    .from(sources)
    .where(and(eq(sources.workspaceId, ws), eq(sources.type, "browser")));
  const list = rows
    .flatMap((r) => r.origins)
    .sort((a, b) => Number(a.startsWith("https:")) - Number(b.startsWith("https:")));
  return new Map(list.flatMap((o) => (hostOf(o) ? [[hostOf(o)!, o] as const] : [])));
}
