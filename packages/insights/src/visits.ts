import { and, eq, or, sql, type SQL } from "drizzle-orm";
import { CLICK_PARAMS } from "@olanva/cookies";
import { asSystem, profiles, visits, type Db, type Tx } from "@olanva/db";
import { hostOf } from "./channels.js";
import { sitesOf } from "./sites.js";

// Someone came to the business by a chat and not by its site, as an app said (B355). When it happened,
// as what an app tells can come late.
const ARRIVED = sql`(s.type = 'connector' and e.body->'context'->>'arrived' = 'true')`;
const CAME_AT = sql`case when ${ARRIVED} and e.body->>'timestamp' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$' then least((e.body->>'timestamp')::timestamptz, e.received_at) else e.received_at end`;

// A visit is what someone does on the site until they are quiet for 30 minutes, or come again by
// another campaign, as someone does who leaves and is won back by an ad. Its first event that
// carries a page or a campaign says how it came, as an identify can be sent without either.
//
// The router writes each down as its events come, so a chart reads a few narrow rows and not every
// event. When people are joined or taken apart, theirs are worked out again from their events.

const QUIET = 30 * 60_000;
const CLICK = new RegExp(`[?&](${CLICK_PARAMS.join("|")})=`);

type Came = {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  click: string | null;
  host: string | null;
  content: string | null;
  term: string | null;
  test: string | null;
};
type Body = Record<string, any>;

// How one event's link came: its campaign, ad click and the site before it. by tells one campaign
// or click from the next, and is null for an event by neither.
// own is every site of the business, as coming from one to another isn't being sent by someone else.
export function cameWith(
  body: Body,
  own: ReadonlySet<string> = new Set(),
): Came & { says: boolean; by: string | null } {
  const ctx = (body["context"] ?? {}) as Body;
  const page = (ctx["page"] ?? {}) as Body;
  // An address can spell a character no text in Postgres may hold.
  const text = (v: unknown) => (typeof v === "string" ? v.replaceAll("\0", "") || null : null);
  // Some libraries send the address's query apart, and leave its utm_ tags in it.
  const address = `${text(page["url"]) ?? ""}${text(page["search"]) ?? ""}`;
  const tags = new URLSearchParams(
    address.includes("?")
      ? address
          .slice(address.indexOf("?") + 1)
          .split("#")[0]!
          .replaceAll("?", "&")
      : "",
  );
  const utm = (field: string, tag: string) =>
    (text((ctx["campaign"] as Body | undefined)?.[field]) ?? text(tags.get(`utm_${tag}`)))?.slice(0, 500) ?? null;
  const [source, medium, campaign, content, term] = [
    utm("source", "source"),
    utm("medium", "medium"),
    utm("name", "campaign"),
    utm("content", "content"),
    utm("term", "term"),
  ];
  const click = CLICK.exec(address)?.[1] ?? null;
  const test = /^[a-z0-9]{4,20}\.[ab]$/.exec(tags.get("ol_test") ?? "")?.[0] ?? null;
  // The site's own address is not where someone came from.
  const [from, here] = [hostOf(text(page["referrer"]) ?? undefined), hostOf(text(page["url"]) ?? undefined)];
  // A campaign is enough on its own, as the click id is only on the page the ad opened.
  const by = [source, medium, campaign].filter(Boolean).join("|") || (click ? `click ${click}` : null);
  return {
    source,
    medium,
    campaign,
    content,
    term,
    click,
    test,
    host: from && from !== here && !own.has(from) ? from.slice(0, 253) : null,
    says: ctx["page"] !== undefined || ctx["campaign"] !== undefined,
    by,
  };
}

// What is known of the visit itself, and not of how it came.
type On = {
  site: string | null;
  page: string | null;
  exitSite: string | null;
  exit: string | null;
  pages: number;
  device: string | null;
  country: string | null;
};

// A page by its path alone, as a query can hold anything. One slash at the end is the same page.
export const pathOf = (url: unknown) => {
  const path = typeof url === "string" ? URL.parse(url)?.pathname : undefined;
  return path ? (path.length > 1 ? path.replace(/\/$/, "") : path).replaceAll("%00", "").slice(0, 500) : null;
};
// By what the browser says it is. An iPad says it is a Mac, and is counted as a computer.
export function deviceOf(agent: unknown): string | null {
  if (typeof agent !== "string" || !agent) return null;
  if (/ipad|tablet|playbook|silk(?!.*mobile)|android(?!.*mobile)/i.test(agent)) return "tablet";
  return /mobi|iphone|ipod|android|windows phone/i.test(agent) ? "phone" : "computer";
}
function where(body: Body): On {
  const ctx = (body["context"] ?? {}) as Body;
  const url = (ctx["page"] as Body | undefined)?.["url"];
  const path = pathOf(url);
  const site = path && typeof url === "string" ? hostOf(url)!.slice(0, 253) || null : null;
  const country = (ctx["location"] as Body | undefined)?.["country"];
  return {
    site,
    page: path,
    exitSite: site,
    exit: path,
    pages: body["type"] === "page" ? 1 : 0,
    device: deviceOf(ctx["userAgent"]),
    country: typeof country === "string" && /^[A-Z]{2}$/.test(country) ? country : null,
  };
}

export type Visit = Came &
  On & {
    id: number | null;
    person: string;
    at: Date;
    until: Date;
    // Whether an event has said how it came, whether the last one said anything, and the campaign or
    // click last heard since the person was last quiet.
    landed: boolean;
    said: boolean;
    held: string | null;
  };
export type Seen = { person: string; at: Date; body: Body };

// One more event of a person, after the visit they were on. Returns that visit, or a new one.
export function onVisit(last: Visit | undefined, e: Seen, own?: ReadonlySet<string>): Visit {
  const came = cameWith(e.body, own);
  const { says, by, ...how } = came;
  const starts = !last || e.at.getTime() - last.until.getTime() > QUIET;
  const held = starts ? null : last.held;
  if (starts || (by !== null && last.said && by !== held))
    return {
      id: null,
      person: e.person,
      at: e.at,
      until: e.at,
      landed: says,
      said: says,
      held: by ?? held,
      ...how,
      ...where(e.body),
    };
  // The first event that knows a thing says it, and the last page seen is where it ended.
  const now = where(e.body);
  if (last.page === null) [last.site, last.page] = [now.site, now.page];
  last.device ??= now.device;
  last.country ??= now.country;
  if (now.exit) [last.exitSite, last.exit] = [now.exitSite, now.exit];
  last.pages += now.pages;
  last.test ??= came.test;
  if (says && !last.landed) Object.assign(last, how, { landed: true });
  if (e.at > last.until) last.until = e.at;
  last.said = says;
  last.held = by ?? held;
  return last;
}

// Takes a batch's events in the order they came, each with whose it is.
export async function keepVisits(tx: Tx, ws: string, seen: Seen[]): Promise<void> {
  if (!seen.length) return;
  const people = [...new Set(seen.map((s) => s.person))];
  const held = await tx
    .selectDistinctOn([visits.person])
    .from(visits)
    .where(and(eq(visits.workspaceId, ws), sql`${visits.person} = any(${sql.param(people)}::text[])`))
    .orderBy(visits.person, sql`${visits.until} desc`, sql`${visits.id} desc`);
  const on = new Map<string, Visit>(held.map((v) => [v.person, v]));
  const touched = new Set<Visit>();
  const own = await sitesOf(tx, ws);
  for (const s of seen) {
    const v = onVisit(on.get(s.person), s, own);
    on.set(s.person, v);
    touched.add(v);
  }
  await write(tx, ws, [...touched]);
}

async function write(tx: Tx, ws: string, list: Visit[]): Promise<void> {
  const col = <T>(l: Visit[], f: (v: Visit) => T, type: string) => sql`${sql.param(l.map(f))}::${sql.raw(type)}[]`;
  const all = (l: Visit[]): SQL =>
    sql.join(
      [
        col(l, (v) => v.until.toISOString(), "timestamptz"),
        col(l, (v) => v.source, "text"),
        col(l, (v) => v.medium, "text"),
        col(l, (v) => v.campaign, "text"),
        col(l, (v) => v.click, "text"),
        col(l, (v) => v.host, "text"),
        col(l, (v) => v.content, "text"),
        col(l, (v) => v.term, "text"),
        col(l, (v) => v.page, "text"),
        col(l, (v) => v.exit, "text"),
        col(l, (v) => v.pages, "int"),
        col(l, (v) => v.site, "text"),
        col(l, (v) => v.exitSite, "text"),
        col(l, (v) => v.test, "text"),
        col(l, (v) => v.device, "text"),
        col(l, (v) => v.country, "text"),
        col(l, (v) => v.landed, "boolean"),
        col(l, (v) => v.said, "boolean"),
        col(l, (v) => v.held, "text"),
      ],
      sql`, `,
    );
  const old = list.filter((v) => v.id !== null);
  if (old.length)
    await tx.execute(sql`update visits v set until = x.until, source = x.source, medium = x.medium, campaign = x.campaign, click = x.click, host = x.host, content = x.content, term = x.term, page = x.page, exit = x.exit, pages = x.pages, site = x.site, exit_site = x.exit_site, test = x.test, device = x.device, country = x.country, landed = x.landed, said = x.said, held = x.held
      from unnest(${col(old, (v) => v.id, "bigint")}, ${all(old)}) x(id, until, source, medium, campaign, click, host, content, term, page, exit, pages, site, exit_site, test, device, country, landed, said, held) where v.id = x.id`);
  const made = list.filter((v) => v.id === null);
  for (let i = 0; i < made.length; i += 5_000) {
    const part = made.slice(i, i + 5_000);
    await tx.execute(sql`insert into visits (workspace_id, person, at, until, source, medium, campaign, click, host, content, term, page, exit, pages, site, exit_site, test, device, country, landed, said, held)
      select ${ws}, x.* from unnest(${col(part, (v) => v.person, "text")}, ${col(part, (v) => v.at.toISOString(), "timestamptz")}, ${all(part)}) x`);
  }
}

// What of an event a visit is worked out from, without the rest of it.
const said = (body: SQL) =>
  sql`jsonb_strip_nulls(jsonb_build_object('page', ${body}->'context'->'page', 'campaign', ${body}->'context'->'campaign', 'userAgent', ${body}->'context'->'userAgent', 'location', ${body}->'context'->'location'))`;

// Everyone who is one of these people now has their visits worked out again from their events.
export async function visitsAgain(tx: Tx, ws: string, roots: string[]): Promise<void> {
  const own = await sitesOf(tx, ws);
  for (const root of roots) {
    const ids = (
      await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.workspaceId, ws), or(eq(profiles.id, root), eq(profiles.mergedInto, root))))
    ).map((p) => p.id);
    await tx
      .delete(visits)
      .where(
        and(
          eq(visits.workspaceId, ws),
          sql`${visits.person} = any(${sql.param([...new Set([root, ...ids])])}::text[])`,
        ),
      );
    if (!ids.length) continue;
    const { rows } = await tx.execute<{ at: string; body: Body }>(sql`
      select ${CAME_AT} as at, jsonb_build_object('type', e.type, 'context', ${said(sql`e.body`)}) as body from events e join sources s on s.id = e.source_id and (s.type = 'browser' or ${ARRIVED})
      where e.workspace_id = ${ws} and e.profile_id = any(${sql.param(ids)}::uuid[]) and not e.ephemeral and e.type <> 'consent' and e.name is distinct from 'Profile Merged' order by 1, e.id`);
    const list: Visit[] = [];
    let last: Visit | undefined;
    for (const r of rows) {
      const v = onVisit(last, { person: root, at: new Date(r.at), body: r.body }, own);
      if (v !== last) list.push((last = v));
    }
    await write(tx, ws, list);
  }
}

// The visits of an install that has events from before this table. Once, as part of an upgrade.
export async function fillVisits(db: Db, say: (line: string) => void = () => {}): Promise<void> {
  const [before] = await asSystem(db, (tx) => tx.select({ id: visits.id }).from(visits).limit(1));
  if (before) return;
  for (const { ws } of (
    await asSystem(db, (tx) =>
      tx.execute<{ ws: string }>(
        sql`select id as ws from workspaces w where exists (select 1 from events e where e.workspace_id = w.id)`,
      ),
    )
  ).rows) {
    say(`${await workOut(db, ws)} visits worked out for ${ws}`);
  }
}

// All of one workspace's visits again, from its events. Returns how many.
export async function workOut(db: Db, ws: string): Promise<number> {
  let made = 0;
  await asSystem(db, async (tx) => {
    // No event is routed meanwhile, as it would start from nothing.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`route:${ws}`}, 0))`);
    await tx.delete(visits).where(eq(visits.workspaceId, ws));
    await tx.execute(sql`declare seen no scroll cursor for
      select coalesce(p.merged_into::text, p.id::text, e.anonymous_id) as person, ${CAME_AT} as at, e.type, ${said(sql`e.body`)} as context
      from events e join sources s on s.id = e.source_id and (s.type = 'browser' or ${ARRIVED}) left join profiles p on p.id = e.profile_id and p.workspace_id = e.workspace_id
      where e.workspace_id = ${ws} and not e.ephemeral and e.type <> 'consent' and e.name is distinct from 'Profile Merged' and (e.profile_id is not null or e.anonymous_id is not null) order by 1, 2, e.id`);
    const own = await sitesOf(tx, ws);
    let last: Visit | undefined;
    for (;;) {
      const { rows } = await tx.execute<{ person: string; at: string; type: string; context: Body }>(
        sql`fetch 20000 from seen`,
      );
      if (!rows.length) break;
      const list: Visit[] = [];
      for (const r of rows) {
        const v = onVisit(
          last?.person === r.person ? last : undefined,
          { person: r.person, at: new Date(r.at), body: { type: r.type, context: r.context } },
          own,
        );
        if (v !== last) {
          // The one before is finished, and the last of a page may go on into the next.
          if (last) list.push(last);
          last = v;
        }
      }
      await write(tx, ws, list);
      made += list.length;
    }
    if (last) {
      await write(tx, ws, [last]);
      made++;
    }
    await tx.execute(sql`close seen`);
  });
  return made;
}
