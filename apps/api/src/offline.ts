import { answer } from "./context.js";
import type { Offline } from "@olanva/api-types";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { identifiersOf, identityRules, route, type Config } from "@olanva/config";
import { adPlatforms, clickOf } from "@olanva/platforms";
import { deliveries, identifiers, imports, profileClickIds, profiles, type Tx } from "@olanva/db";
import { maxAge, type SourceEvent } from "@olanva/plugin-kit";
import { paidIn, reportingCurrency } from "@olanva/insights";
import type { ApiDeps, Env } from "./context.js";
import { published } from "./published.js";

const DAY = 86_400_000;
// How long ad platforms remember a click.
const CLICK_DAYS = 90;
export type Known = { profile: string | null; clicks: string[] };
const pairs = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

// Whom each event is about, and which platforms' ads they clicked in the 90 days before it. An
// event that names its person by a click alone is given the visitor who made that click (B264).
export async function knownPeople(
  tx: Tx,
  ws: string,
  config: Config,
  events: SourceEvent[],
  now: Date,
  country?: string,
): Promise<Known[]> {
  const rules = identityRules(config);
  const named = events.map((e) => identifiersOf(e as never, rules, country));
  const own = events.map((e) => Object.entries((e.context?.["clickIds"] ?? {}) as Record<string, string>));
  const key = (type: string, value: string) => `${type}\n${value}`;
  const by = new Map<string, string>();
  for (const [table, list] of [
    [identifiers, named.flat().map((i) => [i.type, i.value])],
    [profileClickIds, own.flat()],
  ] as [typeof identifiers | typeof profileClickIds, [string, string][]][])
    for (const chunk of pairs([...new Map(list.map((x) => [key(...x), x])).values()], 5000)) {
      const rows = await tx
        .select({
          type: table.type,
          value: table.value,
          profile: sql<string>`coalesce(${profiles.mergedInto}, ${profiles.id})`,
        })
        .from(table)
        .innerJoin(profiles, and(eq(profiles.id, table.profileId), eq(profiles.workspaceId, table.workspaceId)))
        .where(
          and(
            eq(table.workspaceId, ws),
            inArray(table.type, [...new Set(chunk.map((x) => x[0]))]),
            inArray(
              table.value,
              chunk.map((x) => x[1]),
            ),
          ),
        );
      for (const r of rows) by.set(key(r.type, r.value), r.profile);
    }
  const who = events.map(
    (_, i) =>
      [...named[i]!.map((x) => by.get(key(x.type, x.value))), ...own[i]!.map((x) => by.get(key(...x)))].find(
        (p) => p,
      ) ?? null,
  );
  const ids = [...new Set(who.filter((p) => p !== null))];
  const clicks = new Map<string, { type: string; at: number }[]>();
  const visitor = new Map<string, string>();
  for (const chunk of pairs(ids, 5000)) {
    for (const r of await tx
      .select()
      .from(profileClickIds)
      .where(and(eq(profileClickIds.workspaceId, ws), inArray(profileClickIds.profileId, chunk))))
      clicks.set(r.profileId, [...(clicks.get(r.profileId) ?? []), { type: r.type, at: r.capturedAt.getTime() }]);
    for (const r of await tx
      .select()
      .from(identifiers)
      .where(
        and(
          eq(identifiers.workspaceId, ws),
          eq(identifiers.type, "anonymous_id"),
          inArray(identifiers.profileId, chunk),
        ),
      )
      .orderBy(identifiers.lastSeen))
      visitor.set(r.profileId, r.value);
  }
  return events.map((e, i) => {
    const profile = who[i]!;
    const at = e.timestamp ? Date.parse(e.timestamp) : now.getTime();
    const seen = (profile ? (clicks.get(profile) ?? []) : [])
      .filter((c) => c.at <= at && at - c.at <= CLICK_DAYS * DAY)
      .map((c) => c.type);
    if (!named[i]!.length && profile && visitor.has(profile)) e.anonymousId = visitor.get(profile)!;
    return {
      profile,
      clicks: [...new Set([...own[i]!.map(([t]) => t), ...seen].map((t) => clickOf(t)?.platform.name ?? t))],
    };
  });
}

// The ad tools that get an event like these, and how many are too old for each.
export function adTools(deps: ApiDeps, config: Config, events: SourceEvent[], now: Date, source: string) {
  return Object.entries(config.destinations).flatMap(([name, d]) => {
    const module = deps.catalogue[d.module];
    if (module?.category !== "ads" || !module.server) return [];
    const going = events.filter((e) => "rule" in route(d, module, e, { name: source, type: "connector" }));
    const old = going.filter(
      (e) =>
        e.timestamp && now.getTime() - Date.parse(e.timestamp) > maxAge(module, { ...e, context: { ...e.context } }),
    ).length;
    return going.length
      ? [{ destination: name, title: module.title, going: going.length, tooOld: old, needs: d.purposes }]
      : [];
  });
}

// B264: what was sold off the site, how much of it traces back to a visit and an ad, and which ad
// tools were told.
export function offlineRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/offline", async (c) => {
    const ws = c.get("member").workspaceId;
    const since = new Date(deps.now().getTime() - CLICK_DAYS * DAY).toISOString();
    const types = adPlatforms.flatMap((p) => p.clicks.map((k) => k.id));
    // Marked as such, or a sale from a CRM or a file with no word on where. Not a CRM's other stages.
    const off = sql`e.type = 'track' and e.name <> 'Order Refunded' and (e.body->'context'->>'offline' is not null or (e.name in ('Order Completed', 'Deal Won') and (e.body->'context'->'connector'->>'crm' = 'true' or e.body->'context'->'connector'->>'name' = 'csv')))`;
    const { currency } = await c.get("ws")((tx) => reportingCurrency(tx, ws));
    const [rows, sent, files] = await c.get("ws")(
      async (tx) =>
        [
          await tx.execute<{
            place: string;
            currency: string | null;
            n: number;
            value: number;
            worth: number | null;
            known: number;
            clicked: number;
          }>(sql`
          with sold as (
            select distinct on (e.event_id) e.event_id, coalesce(e.body->'context'->>'offline', 'other') as place, case when e.body->'context'->'connector'->>'crm' = 'true' then e.body->'context'->'connector'->>'title' end as crm,
              coalesce(p.merged_into, p.id) as profile, e.happened as at,
              e.paid as value, ${paidIn(currency)} as currency,
              exists (select 1 from jsonb_object_keys(case when jsonb_typeof(e.body->'context'->'clickIds') = 'object' then e.body->'context'->'clickIds' else '{}'::jsonb end) k where k in (${sql.join(
                types.map((t) => sql`${t}`),
                sql`, `,
              )})) as own
            from events e join sources s on s.id = e.source_id left join profiles p on p.id = e.profile_id and p.workspace_id = e.workspace_id
            where e.workspace_id = ${ws} and e.received_at >= ${since}::timestamptz and ${off} order by e.event_id, e.id
          )
          select coalesce(crm, place) as place, currency, count(*)::int as n, coalesce(sum(value), 0)::float8 as value, sum(ol_convert(${ws}, value, currency, ${currency}, (at at time zone 'UTC')::date))::float8 as worth,
            (count(*) filter (where exists (select 1 from profiles vp join events v on v.workspace_id = vp.workspace_id and v.profile_id = vp.id join sources s on s.id = v.source_id and s.type = 'browser' where vp.workspace_id = ${ws} and (vp.id = sold.profile or vp.merged_into = sold.profile))))::int as known,
            (count(*) filter (where own or exists (select 1 from profile_click_ids k where k.workspace_id = ${ws} and k.profile_id = sold.profile and k.captured_at <= sold.at and k.captured_at > sold.at - make_interval(days => ${CLICK_DAYS}))))::int as clicked
          from sold group by 1, 2 order by n desc`),
          await tx.execute<{ destination: string; status: string; n: number }>(sql`
          select d.destination, case when bool_or(d.status in ('sent', 'fired')) then 'sent' when bool_or(d.status in ('dead', 'failed')) then 'failed' when bool_or(d.status in ('pending', 'retrying')) then 'waiting' else 'held' end as status, d.event_id
          from events e join ${deliveries} d on d.event_row = e.id where e.workspace_id = ${ws} and e.received_at >= ${since}::timestamptz and ${off} group by d.destination, d.event_id`),
          await tx
            .select({
              id: imports.id,
              file: imports.file,
              event: sql<string | null>`${imports.spec}->>'event'`,
              actor: imports.actor,
              rows: imports.rows,
              imported: imports.imported,
              skipped: imports.skipped,
              // One still going is given a while.
              // Each table is named, as a bare column inside would be the later one's own.
              stopped: sql<boolean>`imports.imported + imports.skipped < imports.rows and imports.created_at < ${new Date(deps.now().getTime() - 10 * 60_000).toISOString()}::timestamptz
                and not exists (select 1 from imports l where l.workspace_id = ${ws} and l.source_id = imports.source_id and l.file is not distinct from imports.file and l.created_at > imports.created_at and l.imported + l.skipped >= l.rows)`,
              createdAt: imports.createdAt,
            })
            .from(imports)
            .where(and(eq(imports.workspaceId, ws), sql`${imports.spec}->>'type' = 'track'`))
            .orderBy(sql`${imports.createdAt} desc`)
            .limit(10),
        ] as const,
    );
    const { config } = await c.get("ws")((tx) => published(tx, ws));
    const tools = Object.entries(config.destinations)
      .filter(([, d]) => d.enabled && deps.catalogue[d.module]?.category === "ads" && deps.catalogue[d.module]?.server)
      .map(([name, d]) => {
        const of = (s: string) => sent.rows.filter((r) => r.destination === name && r.status === s).length;
        return {
          destination: name,
          title: deps.catalogue[d.module]!.title,
          sent: of("sent"),
          failed: of("failed"),
          waiting: of("waiting"),
          held: of("held"),
        };
      });
    const sum = (k: "n" | "known" | "clicked") => rows.rows.reduce((n, r) => n + r[k], 0);
    const places = new Map<string, number>();
    for (const r of rows.rows) places.set(r.place, (places.get(r.place) ?? 0) + r.n);
    return c.json(
      answer<Offline>({
        days: CLICK_DAYS,
        sales: sum("n"),
        known: sum("known"),
        clicked: sum("clicked"),
        // In what the workspace reports in, each at the rate of its day. unrated has none (D39).
        currency,
        value: rows.rows.reduce((n, r) => n + (r.worth ?? 0), 0),
        unrated: rows.rows
          .filter((r) => r.value && r.worth === null)
          .map((r) => ({ currency: r.currency, amount: r.value })),
        places: [...places].map(([place, n]) => ({ place, n })),
        tools,
        files,
      }),
    );
  });
  return w;
}
