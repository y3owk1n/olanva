import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DestinationModule, RoutedEvent } from "@olanva/destinations";
import { identifiers, profileClickIds, profiles, sources, type Tx } from "@olanva/db";
import { offlineOf } from "@olanva/spec/standard";

// When an event happened: its own time, else when it arrived.
export function eventTime(body: Record<string, unknown>, receivedAt: Date): Date {
  const at = Date.parse(String(body["timestamp"] ?? ""));
  return Number.isNaN(at) ? receivedAt : new Date(at);
}

// B185, B186, B363: what an event lacks and its profile knows, for the modules that ask. The
// identifiers the vendor matches on, as a shopper gives an email once and buys later. The click id
// last seen inside the vendor's window, counted back from when the event happened. An event with a page
// of its own had its browser say which click it came by. And for an ad tool the site's address, when
// a sale on it came without one.
// Only for modules that ask, so nothing reaches a vendor that maps the whole event.
// Read once for the whole batch, and each event answered from that.
export async function fromProfiles(
  tx: Tx,
  module: DestinationModule<any>,
  ws: string,
  list: readonly { profileId: string | null; body: RoutedEvent; receivedAt: Date }[],
): Promise<RoutedEvent[]> {
  const want = module.match?.profile;
  const context = (e: (typeof list)[number]) => (e.body["context"] ?? {}) as Record<string, any>;
  const paged = (e: (typeof list)[number]) =>
    !!(context(e)["page"]?.["url"] ?? (e.body["properties"] as Record<string, unknown> | undefined)?.["url"]);
  // On the site, and not a CRM's, a chat's or a sale made elsewhere.
  const placeless = (e: (typeof list)[number]) =>
    module.category === "ads" &&
    !paged(e) &&
    !context(e)["connector"]?.["crm"] &&
    !context(e)["arrived"] &&
    !offlineOf(e.body);
  const site = list.some(placeless) ? await siteOf(tx, ws) : undefined;
  const placed = (e: (typeof list)[number]): RoutedEvent =>
    site && placeless(e)
      ? { ...e.body, context: { ...context(e), page: { ...context(e)["page"], url: site } } }
      : e.body;
  const asks = (e: (typeof list)[number]) => !!want && !!e.profileId;
  const asked = [...new Set(list.filter(asks).map((e) => e.profileId!))];
  if (!want || !asked.length) return list.map(placed);
  const roots = new Map(
    (
      await tx
        .select({ id: profiles.id, mergedInto: profiles.mergedInto })
        .from(profiles)
        .where(and(eq(profiles.workspaceId, ws), inArray(profiles.id, asked)))
    ).map((p) => [p.id, p.mergedInto ?? p.id]),
  );
  const ids = [...new Set(roots.values())];
  if (!ids.length) return list.map(placed);
  const types = module.match!.clickIds;
  const by = <T extends { profileId: string }>(rows: T[]) => Map.groupBy(rows, (r) => r.profileId);
  const clicks = by(
    want.clickWindowMs && types.length
      ? await tx
          .select()
          .from(profileClickIds)
          .where(
            and(
              eq(profileClickIds.workspaceId, ws),
              inArray(profileClickIds.profileId, ids),
              inArray(profileClickIds.type, [...types]),
            ),
          )
      : [],
  );
  const known = by(
    want.ids.length
      ? await tx
          .select({ profileId: identifiers.profileId, type: identifiers.type, value: identifiers.value })
          .from(identifiers)
          .where(
            and(
              eq(identifiers.workspaceId, ws),
              inArray(identifiers.profileId, ids),
              inArray(identifiers.type, [...want.ids]),
            ),
          )
      : [],
  );

  return list.map((e) => {
    const profile = asks(e) ? roots.get(e.profileId!) : undefined;
    const body = placed(e);
    if (!profile) return body;
    const ctx = (body["context"] ?? {}) as Record<string, any>;
    const at = eventTime(e.body, e.receivedAt).getTime();
    const next: Record<string, any> = { ...ctx };
    if (!types.some((t) => ctx["clickIds"]?.[t]) && (ctx["connector"] || offlineOf(e.body) || !paged(e))) {
      const [last] = (clicks.get(profile) ?? [])
        .filter((r) => r.capturedAt.getTime() <= at && at - r.capturedAt.getTime() <= want.clickWindowMs!)
        .sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime());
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
    return { ...body, context: next };
  });
}

// The first address of the workspace's oldest website.
async function siteOf(tx: Tx, ws: string): Promise<string | undefined> {
  const [web] = await tx
    .select({ origins: sources.origins })
    .from(sources)
    .where(
      and(
        eq(sources.workspaceId, ws),
        eq(sources.type, "browser"),
        isNull(sources.removedAt),
        sql`cardinality(${sources.origins}) > 0`,
      ),
    )
    .orderBy(asc(sources.createdAt))
    .limit(1);
  return web && `${web.origins[0]}/`;
}

// The same for one event.
export const fromProfile = async (
  tx: Tx,
  module: DestinationModule<any>,
  e: { workspaceId: string; profileId: string | null; body: RoutedEvent; receivedAt: Date },
): Promise<RoutedEvent> => (await fromProfiles(tx, module, e.workspaceId, [e]))[0]!;
