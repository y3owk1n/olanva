import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { e164, normalise } from "@fluxwren/destinations";
import { audienceMembers, events, identifiers, profileClickIds, profileConsent, profiles, refusedLinks, rollups, sources, traits, type Tx } from "@fluxwren/db";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";
import { reportingCurrency } from "@fluxwren/insights";
import { published } from "./drafts.js";

// What to call each profile: its name trait, email, phone and user id, in the order given.
export async function labels(tx: Tx, ws: string, ids: string[]) {
  if (ids.length === 0) return [];
  const [known, named] = await Promise.all([
    tx.select().from(identifiers).where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, ids), inArray(identifiers.type, ["email", "phone", "user_id"]))),
    tx.select().from(traits).where(and(eq(traits.workspaceId, ws), inArray(traits.profileId, ids), inArray(traits.name, ["name", "first_name", "last_name", "firstName", "lastName"]))),
  ]);
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return ids.map((p) => {
    const t = (n: string) => named.find((x) => x.profileId === p && x.name === n)?.value;
    const full = str(t("name")) ?? ([str(t("first_name") ?? t("firstName")), str(t("last_name") ?? t("lastName"))].filter(Boolean).join(" ") || undefined);
    const id = (type: string) => known.find((x) => x.profileId === p && x.type === type)?.value;
    return { id: p, name: full ?? null, email: id("email") ?? null, phone: id("phone") ?? null, userId: id("user_id") ?? null };
  });
}

const TYPE = /^[a-z][a-z0-9_]{0,39}$/;

// B76: a profile by any identifier, with its identifiers, traits, consent and click ids.
// B74: an absorbed profile's id answers with the profile it merged into.
export function profileRoutes(_deps: ApiDeps) {
  const w = new Hono<Env>();

  w.get("/profiles", async (c) => {
    need(c.get("member"), "read");
    const q = Object.entries(c.req.queries()).filter(([k]) => TYPE.test(k));
    const [type, values] = q.length === 1 ? q[0]! : [];
    const raw = values?.length === 1 ? values[0]! : undefined;
    if (!type || raw === undefined) throw new ApiError(400, "give one identifier, such as ?email=ann@shop.example or ?user_id=u1");
    const value = type === "email" || type === "phone" ? normalise(type, raw, undefined, e164) : raw.trim();
    const ws = c.get("member").workspaceId;
    const found = value
      ? await c.get("ws")(async (tx) => {
          const [i] = await tx.select({ profileId: identifiers.profileId }).from(identifiers).where(and(eq(identifiers.workspaceId, ws), eq(identifiers.type, type), eq(identifiers.value, value)));
          return i ? view(tx, ws, i.profileId) : null;
        })
      : null;
    if (!found) throw new ApiError(404, `no profile has ${type} ${raw}`);
    return c.json({ profile: found });
  });

  // B214: the known people seen most recently, from the latest events, each under the profile
  // it merged into, with what to call them. A visitor with no email, phone or user id is left out.
  w.get("/profiles/recent", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const people = await c.get("ws")(async (tx) => {
      const seen = await tx.execute<{ id: string; at: string }>(sql`
        select coalesce(p.merged_into, p.id) as id, max(e.received_at) as at
        from (select profile_id, received_at from events where workspace_id = ${ws} and profile_id is not null order by received_at desc limit 2000) e
        join profiles p on p.id = e.profile_id and p.workspace_id = ${ws}
        where exists (select 1 from identifiers i where i.workspace_id = ${ws} and i.profile_id = coalesce(p.merged_into, p.id) and i.type in ('email', 'phone', 'user_id'))
        group by 1 order by 2 desc limit 20`);
      const named = await labels(tx, ws, seen.rows.map((r) => r.id));
      return seen.rows.map((r, i) => ({ ...named[i]!, lastSeenAt: new Date(r.at).toISOString() }));
    });
    return c.json({ people });
  });

  w.get("/profiles/:id", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const id = c.req.param("id");
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ApiError(404, "no such profile");
    const found = await c.get("ws")(async (tx) => {
      const [p] = await tx.select().from(profiles).where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
      return p ? view(tx, ws, p.mergedInto ?? p.id) : null;
    });
    if (!found) throw new ApiError(404, "no such profile");
    return c.json({ profile: found });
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
      const [p] = await tx.select().from(profiles).where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
      if (!p) return null;
      const root = p.mergedInto ?? p.id;
      const absorbed = await tx.select({ id: profiles.id }).from(profiles).where(and(eq(profiles.workspaceId, ws), eq(profiles.mergedInto, root)));
      const all = [root, ...absorbed.map((x) => x.id)];
      const { config } = await published(tx, ws);
      // Each day's money in what the workspace reports in (D39).
      const { currency } = await reportingCurrency(tx, ws);
      const worth = sql`fw_convert(${ws}, ${rollups.valueSum}::numeric, nullif(${rollups.currency}, ''), ${currency}, ${rollups.day})`;
      const [counts, recent, member] = await Promise.all([
        tx
          .select({ event: rollups.event, count: sql<number>`sum(${rollups.count})::int`, value: sql<number>`coalesce(sum(${worth}), 0)::float`, unrated: sql<string[]>`coalesce(array_agg(distinct ${rollups.currency}) filter (where ${rollups.valueSum} <> 0 and ${worth} is null), '{}')`, lastDay: sql<string>`max(${rollups.day})::text` })
          .from(rollups)
          .where(and(eq(rollups.workspaceId, ws), eq(rollups.profileId, root)))
          .groupBy(rollups.event)
          .orderBy(desc(sql`max(${rollups.day})`), rollups.event),
        tx
          .select({ eventId: events.eventId, receivedAt: events.receivedAt, type: events.type, name: events.name, source: sources.name })
          .from(events)
          .innerJoin(sources, eq(sources.id, events.sourceId))
          .where(and(eq(events.workspaceId, ws), inArray(events.profileId, all)))
          .orderBy(desc(events.receivedAt))
          .limit(25),
        tx
          .select({ audience: audienceMembers.audience, joinedAt: audienceMembers.joinedAt })
          .from(audienceMembers)
          .where(and(eq(audienceMembers.workspaceId, ws), eq(audienceMembers.profileId, root), isNull(audienceMembers.leftAt)))
          .orderBy(audienceMembers.audience),
      ]);
      return { id: root, currency, counts, recent, audiences: member.map((m) => ({ ...m, name: config.audiences[m.audience]?.name ?? m.audience })) };
    });
    if (!found) throw new ApiError(404, "no such profile");
    return c.json(found);
  });
  return w;
}

async function view(tx: Tx, ws: string, id: string) {
  const [p] = await tx.select().from(profiles).where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
  if (!p) return null;
  const mine = <T extends typeof identifiers | typeof traits | typeof profileConsent | typeof profileClickIds>(t: T) => and(eq(t.workspaceId, ws), eq(t.profileId, id));
  const [ids, ts, cs, ks] = await Promise.all([
    tx.select().from(identifiers).where(mine(identifiers)),
    tx.select().from(traits).where(mine(traits)),
    tx.select().from(profileConsent).where(mine(profileConsent)),
    tx.select().from(profileClickIds).where(mine(profileClickIds)),
  ]);
  return {
    id: p.id,
    createdAt: p.createdAt,
    identifiers: ids.map((i) => ({ type: i.type, value: i.value, firstSeen: i.firstSeen, lastSeen: i.lastSeen })).sort((a, b) => a.type.localeCompare(b.type) || a.value.localeCompare(b.value)),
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
    .where(and(eq(refusedLinks.workspaceId, ws), or(side(refusedLinks.aType, refusedLinks.aValue), side(refusedLinks.bType, refusedLinks.bValue))))
    .orderBy(desc(refusedLinks.lastSeenAt))
    .limit(100);
  return rows.map((r) => {
    const [type, value] = mine(r.aType, r.aValue) ? [r.bType, r.bValue] : [r.aType, r.aValue];
    return { type, value, reason: r.reason, count: r.count, lastSeenAt: r.lastSeenAt };
  });
}
