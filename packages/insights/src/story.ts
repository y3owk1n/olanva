// One person's visits.
import { type Tx, events, profiles, sources } from "@olanva/db";
import { commerce } from "@olanva/spec";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cameBy } from "./channels.js";
import { MARKED, happened } from "./facts.js";
import { sitesOf } from "./sites.js";

const KEPT = 400;

const QUIET = 30 * 60_000;

type Body = {
  properties?: Record<string, unknown>;
  context?: { campaign?: Record<string, string>; page?: { url?: string; search?: string; referrer?: string } };
};

// A page by its title, else its path.
const pageOf = (b: Body): string | null => {
  const [title, path] = [
    b.properties?.["title"] ?? (b.context?.page as { title?: unknown } | undefined)?.title,
    b.properties?.["path"],
  ];
  return typeof title === "string" && title ? title : typeof path === "string" && path ? path : null;
};

// B249: a person's events as visits, newest first. An event from the shop's server joins the
// visit it happened in, or stands alone.
export async function story(tx: Tx, ws: string, id: string) {
  const e = alias(events, "e");
  const [p] = await tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
  if (!p) return null;
  const root = p.mergedInto ?? p.id;
  const all = await tx
    .select({ id: profiles.id })
    .from(profiles)
    .where(and(eq(profiles.workspaceId, ws), or(eq(profiles.id, root), eq(profiles.mergedInto, root))));
  const rows = await tx
    .select({
      eventId: e.eventId,
      at: sql<string>`${happened}`,
      type: e.type,
      name: e.name,
      body: e.body,
      source: sources.name,
      from: sources.type,
      module: sources.module,
    })
    .from(e)
    .innerJoin(sources, eq(sources.id, e.sourceId))
    .where(
      and(
        eq(e.workspaceId, ws),
        inArray(
          e.profileId,
          all.map((x) => x.id),
        ),
      ),
    )
    .orderBy(desc(sql`${happened}`), desc(e.id))
    .limit(KEPT);
  // A product seen once with its name keeps it wherever only its id is given.
  const names = new Map<string, string>();
  for (const r of rows)
    for (const x of commerce((r.body as Body).properties).products) if (x.name) names.set(x.id, x.name);

  type Did = {
    eventId: string;
    at: Date;
    type: string;
    name: string | null;
    products: { id: string; name: string | null }[];
    value: number | null;
    currency: string | null;
    page: string | null;
  };
  // place is where something off the site was, or the app that told of it.
  type Visit = {
    at: Date;
    until: Date;
    channel: string | null;
    campaign: string | null;
    source: string;
    place: string | null;
    did: Did[];
  };
  const own = await sitesOf(tx, ws);
  const out: Visit[] = [];
  const seen = new Set<string>();
  let visit: Visit | undefined;
  const landed = new Set<Visit>();
  // The campaign or ad click the visit last came by.
  let by: string | null = null;
  for (const row of rows.reverse()) {
    const r = { ...row, at: new Date(row.at) };
    // The site's copy and the server's are one event.
    if (seen.has(r.eventId)) continue;
    seen.add(r.eventId);
    const body = r.body as Body;
    const context = body.context as { offline?: string; connector?: { title?: string } } | undefined;
    const place =
      context?.offline ??
      (r.source === MARKED
        ? "marked"
        : r.module === "csv"
          ? "file"
          : r.from === "connector"
            ? (context?.connector?.title ?? r.source)
            : null);
    const came =
      r.from === "browser" ||
      (r.from === "connector" && (body.context as { arrived?: unknown } | undefined)?.arrived === true)
        ? cameBy(body.context, own)
        : undefined;
    // Won back by another campaign, it is another visit, as Performance counts it.
    const back = !!visit && !!came?.by && landed.has(visit) && came.by !== by;
    // What happened in a store is no part of a visit to the site.
    if (
      !visit ||
      back ||
      r.at.getTime() - visit.until.getTime() > QUIET ||
      (place !== visit.place && !!(context?.offline || r.module === "csv" || visit.place))
    )
      (out.push((visit = { at: r.at, until: r.at, channel: null, campaign: null, source: r.source, place, did: [] })),
        (by = null));
    if (came?.by) by = came.by;
    // How they came is on the first event that says. An identify can arrive before the page.
    const says = !!(body.context?.campaign ?? body.context?.page);
    if (came && (visit.channel === null || (says && !landed.has(visit)))) {
      if (says) landed.add(visit);
      visit.channel = came.channel;
      visit.campaign = came.campaign;
    }
    visit.until = r.at;
    const bought = commerce(body.properties);
    visit.did.push({
      eventId: r.eventId,
      at: r.at,
      type: r.type,
      name: r.name,
      products: bought.products.map((x) => ({ id: x.id, name: names.get(x.id) ?? null })),
      value: r.type === "track" ? (bought.value ?? null) : null,
      currency: bought.currency ?? null,
      page: r.type === "page" ? pageOf(body) : null,
    });
  }
  return { visits: out.reverse(), more: rows.length === KEPT };
}
