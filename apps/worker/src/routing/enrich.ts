import { and, eq, inArray } from "drizzle-orm";
import type { DestinationModule, RoutedEvent } from "@olanva/destinations";
import { identifiers, profileClickIds, profiles, type Tx } from "@olanva/db";
import { offlineOf } from "@olanva/spec/standard";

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
// Read once for the whole batch, and each event answered from that.
export async function fromProfiles(tx: Tx, module: DestinationModule<any>, ws: string, list: readonly { profileId: string | null; body: RoutedEvent; receivedAt: Date }[]): Promise<RoutedEvent[]> {
  const want = module.match?.profile;
  const asks = (e: (typeof list)[number]) => !!want && !!e.profileId && !!((e.body["context"] as Record<string, any> | undefined)?.["connector"] || offlineOf(e.body) || want.always);
  const asked = [...new Set(list.filter(asks).map((e) => e.profileId!))];
  if (!want || !asked.length) return list.map((e) => e.body);
  const roots = new Map((await tx.select({ id: profiles.id, mergedInto: profiles.mergedInto }).from(profiles).where(and(eq(profiles.workspaceId, ws), inArray(profiles.id, asked)))).map((p) => [p.id, p.mergedInto ?? p.id]));
  const ids = [...new Set(roots.values())];
  if (!ids.length) return list.map((e) => e.body);
  const types = module.match!.clickIds;
  const by = <T extends { profileId: string }>(rows: T[]) => Map.groupBy(rows, (r) => r.profileId);
  const clicks = by(want.clickWindowMs && types.length ? await tx.select().from(profileClickIds).where(and(eq(profileClickIds.workspaceId, ws), inArray(profileClickIds.profileId, ids), inArray(profileClickIds.type, [...types]))) : []);
  const known = by(want.ids.length ? await tx.select({ profileId: identifiers.profileId, type: identifiers.type, value: identifiers.value }).from(identifiers).where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, ids), inArray(identifiers.type, [...want.ids]))) : []);

  return list.map((e) => {
    const profile = asks(e) ? roots.get(e.profileId!) : undefined;
    if (!profile) return e.body;
    const ctx = (e.body["context"] ?? {}) as Record<string, any>;
    const at = eventTime(e.body, e.receivedAt).getTime();
    const next: Record<string, any> = { ...ctx };
    if (!types.some((t) => ctx["clickIds"]?.[t])) {
      const [last] = (clicks.get(profile) ?? []).filter((r) => r.capturedAt.getTime() <= at && at - r.capturedAt.getTime() <= want.clickWindowMs!).sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime());
      if (last) {
        next["clickIds"] = { ...ctx["clickIds"], [last.type]: last.value };
        next["clickSeen"] = { ...ctx["clickSeen"], [last.type]: last.capturedAt.getTime() };
      }
    }
    const rows = known.get(profile) ?? [];
    if (want.ids.length) {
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
  });
}

// The same for one event.
export const fromProfile = async (tx: Tx, module: DestinationModule<any>, e: { workspaceId: string; profileId: string | null; body: RoutedEvent; receivedAt: Date }): Promise<RoutedEvent> => (await fromProfiles(tx, module, e.workspaceId, [e]))[0]!;
