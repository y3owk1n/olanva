import type { Profile, ProfileActivity, RecentPerson } from "@olanva/api-types";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { z } from "zod";
import { e164, normalise } from "@olanva/plugin-kit";
import {
  audienceMembers,
  events,
  identifiers,
  profileClickIds,
  profileConsent,
  profiles,
  refusedLinks,
  rollups,
  sources,
  traits,
  type Tx,
} from "@olanva/db";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { channelOf, happened, reportingCurrency } from "@olanva/insights";
import { published } from "./published.js";

// What to call each profile: its name trait, email, phone and user id, in the order given.
export async function labels(tx: Tx, ws: string, ids: string[]) {
  if (ids.length === 0) return [];
  const [known, named] = [
    await tx
      .select()
      .from(identifiers)
      .where(
        and(
          eq(identifiers.workspaceId, ws),
          inArray(identifiers.profileId, ids),
          inArray(identifiers.type, ["email", "phone", "user_id"]),
        ),
      ),
    await tx
      .select()
      .from(traits)
      .where(
        and(
          eq(traits.workspaceId, ws),
          inArray(traits.profileId, ids),
          inArray(traits.name, ["name", "first_name", "last_name", "firstName", "lastName"]),
        ),
      ),
  ];
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return ids.map((p) => {
    const t = (n: string) => named.find((x) => x.profileId === p && x.name === n)?.value;
    const full =
      str(t("name")) ??
      ([str(t("first_name") ?? t("firstName")), str(t("last_name") ?? t("lastName"))].filter(Boolean).join(" ") ||
        undefined);
    const id = (type: string) => known.find((x) => x.profileId === p && x.type === type)?.value;
    return {
      id: p,
      name: full ?? null,
      email: id("email") ?? null,
      phone: id("phone") ?? null,
      userId: id("user_id") ?? null,
    };
  });
}

const SHOWN = 50;
// What a person kept, from what they bought or signed less what went back (B269).
export const MONEY = sql`('Order Completed', 'Deal Won', 'Order Refunded')`;
export const kept = (ws: string, currency: string | null) =>
  sql`ol_convert(${ws}, r.value_sum::numeric, nullif(r.currency, ''), ${currency}, r.day) * case when r.event = 'Order Refunded' then -1 else 1 end`;

const TYPE = /^[a-z][a-z0-9_]{0,39}$/;

// B76: a profile by any identifier, with its identifiers, traits, consent and click ids.
// B74: an absorbed profile's id answers with the profile it merged into.
export function profileRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  w.get("/profiles", async (c) => {
    need(c.get("member"), "read");
    const q = Object.entries(c.req.queries()).filter(([k]) => TYPE.test(k));
    const [type, values] = q.length === 1 ? q[0]! : [];
    const raw = values?.length === 1 ? values[0]! : undefined;
    if (!type || raw === undefined)
      throw new ApiError(400, "give one identifier, such as ?email=ann@shop.example or ?user_id=u1");
    const value = type === "email" || type === "phone" ? normalise(type, raw, undefined, e164) : raw.trim();
    const ws = c.get("member").workspaceId;
    const found = value
      ? await c.get("ws")(async (tx) => {
          const [i] = await tx
            .select({ profileId: identifiers.profileId })
            .from(identifiers)
            .where(and(eq(identifiers.workspaceId, ws), eq(identifiers.type, type), eq(identifiers.value, value)));
          return i ? view(tx, ws, i.profileId) : null;
        })
      : null;
    if (!found) throw new ApiError(404, `no profile has ${type} ${raw}`);
    return c.json(answer<{ profile: Profile }>({ profile: found }));
  });

  // B214, B273: known people, by who was here last, who spent the most or who is new, or whose name or
  // identifier holds what was typed. Each with what they last did, what first brought them and what
  // they kept. A visitor with no email, phone or user id is left out.
  w.get("/profiles/recent", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const show = z.enum(["seen", "spent", "new"]).catch("seen").parse(c.req.query("show"));
    const typed = (c.req.query("q") ?? "").trim().slice(0, 100);
    const out = await c.get("ws")(async (tx) => {
      const { currency } = await reportingCurrency(tx, ws);
      const like = `%${typed.replace(/[\\%_]/g, "\\$&")}%`;
      const known = sql`exists (select 1 from identifiers i where i.workspace_id = ${ws} and i.profile_id = p.id and i.type in ('email', 'phone', 'user_id'))`;
      // An old sale from a file says nothing of who was here lately.
      const picked = typed
        ? sql`select profile_id as id, null::numeric as rank from identifiers where workspace_id = ${ws} and type in ('email', 'phone', 'user_id') and value ilike ${like}
            union select profile_id, null from traits where workspace_id = ${ws} and name in ('name', 'first_name', 'last_name', 'firstName', 'lastName') group by profile_id
              having coalesce(max(value #>> '{}') filter (where name = 'name'), concat_ws(' ', max(value #>> '{}') filter (where name in ('first_name', 'firstName')), max(value #>> '{}') filter (where name in ('last_name', 'lastName')))) ilike ${like}
            limit ${SHOWN}`
        : show === "spent"
          ? sql`select r.profile_id as id, sum(${kept(ws, currency)}) as rank from rollups r where r.workspace_id = ${ws} and r.event in ${MONEY} group by 1 having sum(${kept(ws, currency)}) > 0 order by 2 desc limit ${SHOWN}`
          : show === "new"
            ? sql`select p.id, extract(epoch from min(i.first_seen)) as rank from profiles p join identifiers i on i.workspace_id = p.workspace_id and i.profile_id = p.id
                where p.workspace_id = ${ws} and p.merged_into is null and p.created_at > ${new Date(deps.now().getTime() - 7 * 86_400_000).toISOString()}::timestamptz and ${known}
                group by 1 having min(i.first_seen) > ${new Date(deps.now().getTime() - 7 * 86_400_000).toISOString()}::timestamptz order by 2 desc limit ${SHOWN}`
            : sql`select coalesce(p.merged_into, p.id) as id, extract(epoch from max(l.at)) as rank
                from (select e.profile_id, ${happened} as at, e.received_at from events e where e.workspace_id = ${ws} and e.profile_id is not null order by e.received_at desc limit 2000) l
                join profiles p on p.id = l.profile_id and p.workspace_id = ${ws}
                where l.received_at - l.at < interval '1 day' and exists (select 1 from identifiers i where i.workspace_id = ${ws} and i.profile_id = coalesce(p.merged_into, p.id) and i.type in ('email', 'phone', 'user_id'))
                group by 1 order by 2 desc limit ${SHOWN}`;
      const rows = (
        await tx.execute<{
          id: string;
          at: string | null;
          type: string | null;
          name: string | null;
          spent: number;
          orders: number;
          source: string | null;
          medium: string | null;
          campaign: string | null;
        }>(sql`
          with picked as (${picked})
          select k.id, l.at, l.type, l.name, coalesce(m.spent, 0)::float8 as spent, coalesce(m.orders, 0)::int as orders, u.source, u.medium, u.campaign
          from picked k
          left join lateral (select ${happened} as at, e.type, e.name from events e where e.workspace_id = ${ws} and e.type in ('track', 'page') and e.name is distinct from 'Profile Merged'
            and e.profile_id in (select p.id from profiles p where p.workspace_id = ${ws} and (p.id = k.id or p.merged_into = k.id)) order by 1 desc, e.id desc limit 1) l on true
          left join lateral (select sum(${kept(ws, currency)}) as spent, sum(r.count) filter (where r.event <> 'Order Refunded') as orders from rollups r where r.workspace_id = ${ws} and r.profile_id = k.id and r.event in ${MONEY}) m on true
          left join lateral (select max(t.value #>> '{}') filter (where t.name = 'first_utm_source') as source, max(t.value #>> '{}') filter (where t.name = 'first_utm_medium') as medium, max(t.value #>> '{}') filter (where t.name = 'first_utm_campaign') as campaign
            from traits t where t.workspace_id = ${ws} and t.profile_id = k.id and t.name like 'first\\_utm\\_%') u on true
          order by k.rank desc nulls last, l.at desc nulls last`)
      ).rows;
      const named = await labels(
        tx,
        ws,
        rows.map((r) => r.id),
      );
      return {
        currency,
        people: rows.map((r, i) => ({
          ...named[i]!,
          lastSeenAt: r.at ? new Date(r.at).toISOString() : null,
          did: r.type ? { type: r.type, name: r.name } : null,
          spent: Math.max(0, r.spent),
          orders: r.orders,
          // What first brought them, when a link said.
          came:
            r.source || r.campaign
              ? {
                  channel: channelOf({ source: r.source, medium: r.medium, host: null, click: null }),
                  campaign: r.campaign,
                }
              : null,
        })),
      };
    });
    return c.json(answer<{ people: RecentPerson[] }>(out));
  });

  w.get("/profiles/:id", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const id = c.req.param("id");
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError(404, "no such profile");
    const found = await c.get("ws")(async (tx) => {
      const [p] = await tx
        .select()
        .from(profiles)
        .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
      return p ? view(tx, ws, p.mergedInto ?? p.id) : null;
    });
    if (!found) throw new ApiError(404, "no such profile");
    return c.json(answer<{ profile: Profile }>({ profile: found }));
  });

  // B214: what a person did and where they are, for the console's profile page.
  // Counts come from the survivor's daily counts, which a merge adds up (B207). Events keep the
  // profile they resolved to, so recent events read every profile merged into this one.
  w.get("/profiles/:id/activity", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const id = c.req.param("id");
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError(404, "no such profile");
    const found = await c.get("ws")(async (tx) => {
      const [p] = await tx
        .select()
        .from(profiles)
        .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
      if (!p) return null;
      const root = p.mergedInto ?? p.id;
      const absorbed = await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.workspaceId, ws), eq(profiles.mergedInto, root)));
      const all = [root, ...absorbed.map((x) => x.id)];
      const { config } = await published(tx, ws);
      // Each day's money in what the workspace reports in (D39).
      const { currency } = await reportingCurrency(tx, ws);
      const worth = sql`ol_convert(${ws}, ${rollups.valueSum}::numeric, nullif(${rollups.currency}, ''), ${currency}, ${rollups.day})`;
      const [counts, recent, member] = [
        await tx
          .select({
            event: rollups.event,
            count: sql<number>`sum(${rollups.count})::int`,
            value: sql<number>`coalesce(sum(${worth}), 0)::float`,
            unrated: sql<
              string[]
            >`coalesce(array_agg(distinct ${rollups.currency}) filter (where ${rollups.valueSum} <> 0 and ${worth} is null), '{}')`,
            lastDay: sql<string>`max(${rollups.day})::text`,
          })
          .from(rollups)
          .where(and(eq(rollups.workspaceId, ws), eq(rollups.profileId, root)))
          .groupBy(rollups.event)
          .orderBy(desc(sql`max(${rollups.day})`), rollups.event),
        await tx
          .select({
            eventId: events.eventId,
            receivedAt: events.receivedAt,
            type: events.type,
            name: events.name,
            source: sources.name,
          })
          .from(events)
          .innerJoin(sources, eq(sources.id, events.sourceId))
          .where(and(eq(events.workspaceId, ws), inArray(events.profileId, all)))
          .orderBy(desc(events.receivedAt))
          .limit(25),
        await tx
          .select({ audience: audienceMembers.audience, joinedAt: audienceMembers.joinedAt })
          .from(audienceMembers)
          .where(
            and(
              eq(audienceMembers.workspaceId, ws),
              eq(audienceMembers.profileId, root),
              isNull(audienceMembers.leftAt),
            ),
          )
          .orderBy(audienceMembers.audience),
      ];
      return {
        id: root,
        currency,
        counts,
        recent,
        audiences: member.map((m) => ({ ...m, name: config.audiences[m.audience]?.name ?? m.audience })),
      };
    });
    if (!found) throw new ApiError(404, "no such profile");
    return c.json(answer<ProfileActivity>(found));
  });
  return w;
}

async function view(tx: Tx, ws: string, id: string) {
  const [p] = await tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
  if (!p) return null;
  const mine = <T extends typeof identifiers | typeof traits | typeof profileConsent | typeof profileClickIds>(t: T) =>
    and(eq(t.workspaceId, ws), eq(t.profileId, id));
  const [ids, ts, cs, ks] = [
    await tx.select().from(identifiers).where(mine(identifiers)),
    await tx.select().from(traits).where(mine(traits)),
    await tx.select().from(profileConsent).where(mine(profileConsent)),
    await tx.select().from(profileClickIds).where(mine(profileClickIds)),
  ];
  return {
    id: p.id,
    createdAt: p.createdAt,
    identifiers: ids
      .map((i) => ({ type: i.type, value: i.value, firstSeen: i.firstSeen, lastSeen: i.lastSeen }))
      .sort((a, b) => a.type.localeCompare(b.type) || a.value.localeCompare(b.value)),
    traits: Object.fromEntries(ts.map((t) => [t.name, { value: t.value, source: t.source, at: t.at }])),
    consent: Object.fromEntries(cs.map((x) => [x.purpose, { granted: x.granted, source: x.source, at: x.at }])),
    clickIds: Object.fromEntries(ks.map((k) => [k.type, { value: k.value, capturedAt: k.capturedAt }])),
    // B72: links refused for one of its identifiers, by the identifier on the other side.
    refused: await refused(tx, ws, ids),
  };
}

async function refused(tx: Tx, ws: string, ids: { type: string; value: string }[]) {
  if (ids.length === 0) return [];
  const mine = (t: string, v: string) => ids.some((i) => i.type === t && i.value === v);
  const side = (a: AnyPgColumn, b: AnyPgColumn) => or(...ids.map((i) => and(eq(a, i.type), eq(b, i.value))));
  const rows = await tx
    .select()
    .from(refusedLinks)
    .where(
      and(
        eq(refusedLinks.workspaceId, ws),
        or(side(refusedLinks.aType, refusedLinks.aValue), side(refusedLinks.bType, refusedLinks.bValue)),
      ),
    )
    .orderBy(desc(refusedLinks.lastSeenAt))
    .limit(100);
  return rows.map((r) => {
    const [type, value] = mine(r.aType, r.aValue) ? [r.bType, r.bValue] : [r.aType, r.aValue];
    return { type, value, reason: r.reason, count: r.count, lastSeenAt: r.lastSeenAt };
  });
}
