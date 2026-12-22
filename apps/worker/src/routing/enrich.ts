import { and, eq, inArray } from "drizzle-orm";
import type { DestinationModule, RoutedEvent } from "@fluxwren/destinations";
import { identifiers, profileClickIds, profiles, type Tx } from "@fluxwren/db";
import { offlineOf } from "@fluxwren/spec/standard";

// When an event happened: its own time, else when it arrived.
export function eventTime(body: Record<string, unknown>, receivedAt: Date): Date {
  const at = Date.parse(String(body["timestamp"] ?? ""));
  return Number.isNaN(at) ? receivedAt : new Date(at);
}

// B185, B186, B264: an event from a connected app, or a sale made off the site, carries what its
// profile knows that the vendor matches on. The click id it was last seen with inside the vendor's
// click window, counted back from when the event happened, and the identifiers the module asks for
// that the event lacks.
// Only for modules that ask, so nothing reaches a vendor that maps the whole event. An engagement
// tool asks for every event, as it keys each on the person (D29).
export async function fromProfile(tx: Tx, module: DestinationModule<any>, e: { workspaceId: string; profileId: string | null; body: RoutedEvent; receivedAt: Date }): Promise<RoutedEvent> {
  const want = module.match?.profile;
  const ctx = (e.body["context"] ?? {}) as Record<string, any>;
  if (!want || !e.profileId || !(ctx["connector"] || offlineOf(e.body) || want.always)) return e.body;
  const [p] = await tx.select({ id: profiles.id, mergedInto: profiles.mergedInto }).from(profiles).where(and(eq(profiles.workspaceId, e.workspaceId), eq(profiles.id, e.profileId)));
  if (!p) return e.body;
  const profileId = p.mergedInto ?? p.id;
  const at = eventTime(e.body, e.receivedAt).getTime();
  const next: Record<string, any> = { ...ctx };

  const types = module.match!.clickIds;
  if (want.clickWindowMs && types.length && !types.some((t) => ctx["clickIds"]?.[t])) {
    const rows = await tx.select().from(profileClickIds).where(and(eq(profileClickIds.workspaceId, e.workspaceId), eq(profileClickIds.profileId, profileId), inArray(profileClickIds.type, [...types])));
    const [last] = rows.filter((r) => r.capturedAt.getTime() <= at && at - r.capturedAt.getTime() <= want.clickWindowMs!).sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime());
    if (last) {
      next["clickIds"] = { ...ctx["clickIds"], [last.type]: last.value };
      next["clickSeen"] = { ...ctx["clickSeen"], [last.type]: last.capturedAt.getTime() };
    }
  }

  if (want.ids.length) {
    const rows = await tx.select({ type: identifiers.type, value: identifiers.value }).from(identifiers).where(and(eq(identifiers.workspaceId, e.workspaceId), eq(identifiers.profileId, profileId), inArray(identifiers.type, [...want.ids])));
    const traits = { ...(ctx["traits"] ?? {}) } as Record<string, unknown>;
    const own = (k: string) => (e.body["traits"] as Record<string, unknown> | undefined)?.[k] ?? traits[k];
    const external = [...((ctx["externalIds"] as { type: string; id: string }[] | undefined) ?? [])];
    for (const r of rows) {
      if (r.type === "email" || r.type === "phone") {
        if (!own(r.type)) traits[r.type] = r.value;
      } else if (!external.some((x) => x.type === r.type)) external.push({ type: r.type, id: r.value });
    }
    if (Object.keys(traits).length) next["traits"] = traits;
    if (external.length) next["externalIds"] = external;
  }
  return { ...e.body, context: next };
}
