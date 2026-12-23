import { and, asc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { identifiersOf, identityRules, system, type Config, type Id } from "@olanva/config";
import {
  events,
  identifiers,
  keptApart,
  profileClickIds,
  profileConsent,
  profiles,
  sources,
  traits,
  type Tx,
} from "@olanva/db";
import { visitsAgain } from "@olanva/insights";
import { Known } from "./known.js";
import { eventTime, learn, links, merge, pairOf, rowOf, touch, type Ctx } from "./profile.js";

// B278, B279: a person joins two profiles, or takes one apart. The rules of D13 only say what
// joins by itself, so neither limit nor blocklist holds a person back.

type Body = Record<string, any>;
type By = { tx: Tx; ws: string; config: Config; now: Date };
const key = (i: Id) => `${i.type}\n${i.value}`;

// The profile an id answers for now, locked with its identifiers so no event joins it meanwhile.
async function hold(tx: Tx, ws: string, id: string) {
  const [p] = await tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
  if (!p) return null;
  const root = p.mergedInto ?? p.id;
  const ids = await tx
    .select()
    .from(identifiers)
    .where(and(eq(identifiers.workspaceId, ws), eq(identifiers.profileId, root)))
    .orderBy(asc(identifiers.type), asc(identifiers.value))
    .for("update");
  return { root, ids };
}

// Joins two profiles as an event would (B74, B77). moved: what the absorbed one had, to take apart again.
export async function joinPeople(by: By, x: string, y: string): Promise<{ id: string; moved: Id[] } | null> {
  const { tx, ws, config, now } = by;
  // In one order, so two people joining the same two never wait on each other.
  const [first, second] = [x, y].sort();
  const [a, b] = [await hold(tx, ws, first!), await hold(tx, ws, second!)];
  if (!a || !b || a.root === b.root) return null;
  const pair = pairOf(a.root, b.root);
  await tx
    .delete(keptApart)
    .where(and(eq(keptApart.workspaceId, ws), eq(keptApart.a, pair.a), eq(keptApart.b, pair.b)));
  // Profile Merged goes out under the source either was last seen on, else any the workspace has.
  const [seen] = await tx
    .select({
      id: sources.id,
      name: sources.name,
      type: sources.type,
      country: sources.country,
      currency: sources.currency,
    })
    .from(sources)
    .leftJoin(events, and(eq(events.sourceId, sources.id), inArray(events.profileId, [a.root, b.root])))
    .where(eq(sources.workspaceId, ws))
    .orderBy(sql`${events.receivedAt} desc nulls last`)
    .limit(1);
  if (!seen) return null;
  const c: Ctx = { tx, ws, rules: identityRules(config), at: now, eventId: "", source: seen, receivedAt: now };
  const id = await merge(c, a.root, b.root);
  return { id, moved: (id === a.root ? b : a).ids.map(({ type, value }) => ({ type, value })) };
}

export type Split = { id: string; other: string; events: number; orders: number };
const PAGE = 1000;

// Gives some of a profile's identifiers a profile of their own, and the events that are theirs:
// each event goes to its highest priority identifier, as when it came. Events older than are
// kept can't be told apart, so what they counted stays with the first.
export async function splitPerson(by: By & { actor: string }, id: string, theirs: Id[]): Promise<Split | null> {
  const { tx, ws, config, now } = by;
  const held = await hold(tx, ws, id);
  if (!held) return null;
  const wanted = new Set(theirs.map(key));
  const moving = held.ids.filter((i) => wanted.has(key(i)));
  if (!moving.length || moving.length === held.ids.length || moving.length !== wanted.size) return null;
  const { root } = held;
  const rules = identityRules(config);

  const born = moving.reduce((t, i) => (i.firstSeen < t ? i.firstSeen : t), moving[0]!.firstSeen);
  const [made] = await tx.insert(profiles).values({ workspaceId: ws, createdAt: born }).returning({ id: profiles.id });
  const other = made!.id;
  await tx
    .update(identifiers)
    .set({ profileId: other })
    .where(
      and(
        eq(identifiers.workspaceId, ws),
        eq(identifiers.profileId, root),
        or(...moving.map((i) => and(eq(identifiers.type, i.type), eq(identifiers.value, i.value)))),
      ),
    );
  const owner = new Map(held.ids.map((i) => [key(i), wanted.has(key(i)) ? other : root]));

  const absorbed = (
    await tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.workspaceId, ws), eq(profiles.mergedInto, root)))
  ).map((p) => p.id);
  const srcs = new Map(
    (
      await tx
        .select({
          id: sources.id,
          name: sources.name,
          type: sources.type,
          country: sources.country,
          currency: sources.currency,
        })
        .from(sources)
        .where(eq(sources.workspaceId, ws))
    ).map((s) => [s.id, s]),
  );
  type Row = typeof events.$inferSelect;
  const each = async (fn: (e: Row, c: Ctx) => Promise<void>, of: string[]) => {
    for (let after = 0; ;) {
      const page = await tx
        .select()
        .from(events)
        .where(and(eq(events.workspaceId, ws), inArray(events.profileId, of), gt(events.id, after)))
        .orderBy(asc(events.id))
        .limit(PAGE);
      for (const e of page)
        await fn(e, {
          tx,
          ws,
          rules,
          at: eventTime(e.body as Body, e.receivedAt),
          eventId: e.eventId,
          source: srcs.get(e.sourceId)!,
          receivedAt: e.receivedAt,
        });
      if (page.length < PAGE) return;
      after = page.at(-1)!.id;
    }
  };

  // Whose each event is, and what the first profile learned at those moments.
  const mine: number[] = [];
  const at = new Set<number>();
  // Which absorbed ids held mostly the other's events, so an old link to one finds the right person.
  const tally = new Map<string, [stays: number, goes: number]>();
  let orders = 0;
  await each(
    async (e, c) => {
      const body = e.body as Body;
      const whose =
        identifiersOf(body, rules, c.source.country ?? undefined)
          .map((i) => owner.get(key(i)))
          .find(Boolean) ?? root;
      const n = tally.get(e.profileId!) ?? [0, 0];
      n[whose === other ? 1 : 0]++;
      tally.set(e.profileId!, n);
      if (whose !== other) return;
      mine.push(e.id);
      at.add(c.at.getTime());
      // A choice, a CRM's record of one and an ad click each carry their own time.
      const ctx = body["context"] ?? {};
      const said = Array.isArray(ctx["sourceConsent"])
        ? (ctx["sourceConsent"] as Body[]).map((x) => Math.min(Date.parse(x?.["at"]), e.receivedAt.getTime()))
        : [];
      for (const t of [
        Date.parse(ctx["consent"]?.["at"]),
        ...said,
        ...Object.values((ctx["clickSeen"] ?? {}) as Record<string, number>),
      ])
        if (Number.isFinite(t)) at.add(t);
      if (!e.counted || typeof body["event"] !== "string" || system(body)) return;
      if (body["event"] === "Order Completed") orders++;
      const r = rowOf(body, config, c.source, c.at);
      // The row it was counted in, which has other details if the ones to keep have changed since.
      const took = await tx.execute<{
        dims: string;
      }>(sql`update rollups set count = count - 1, value_sum = value_sum - ${r.value} where ctid = (
      select ctid from rollups where workspace_id = ${ws} and profile_id = ${root} and event = ${r.event} and day = ${r.day} and currency = ${r.currency} and count > 0
      order by dims = ${r.dims} desc, count desc limit 1) returning dims`);
      if (!took.rows[0]) return;
      await tx.execute(sql`insert into rollups (workspace_id, profile_id, event, day, dims, currency, count, value_sum)
      values (${ws}, ${other}, ${r.event}, ${r.day}, ${took.rows[0].dims}, ${r.currency}, 1, ${r.value})
      on conflict (workspace_id, profile_id, event, day, dims, currency) do update set count = rollups.count + 1, value_sum = rollups.value_sum + excluded.value_sum`);
    },
    [root, ...absorbed],
  );
  await tx.execute(sql`delete from rollups where workspace_id = ${ws} and profile_id = ${root} and count <= 0`);
  for (let i = 0; i < mine.length; i += PAGE)
    await tx
      .update(events)
      .set({ profileId: other })
      .where(and(eq(events.workspaceId, ws), inArray(events.id, mine.slice(i, i + PAGE))));
  for (const p of absorbed) {
    const [stays, goes] = tally.get(p) ?? [0, 0];
    if (goes <= stays) continue;
    await tx
      .update(events)
      .set({ profileId: root })
      .where(and(eq(events.workspaceId, ws), eq(events.profileId, p)));
    await tx
      .update(profiles)
      .set({ mergedInto: other, updatedAt: sql`now()` })
      .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, p)));
  }

  // What the first learned from the other's events goes, and what is its own is learned again.
  const from = <T extends typeof traits | typeof profileConsent | typeof profileClickIds>(t: T) =>
    and(eq(t.workspaceId, ws), eq(t.profileId, root));
  const theirsBy = (t: Date) => at.has(t.getTime());
  let dropped = 0;
  for (const t of await tx.select().from(traits).where(from(traits)))
    if (theirsBy(t.at))
      dropped += (await tx.delete(traits).where(and(from(traits), eq(traits.name, t.name)))).rowCount ?? 0;
  for (const t of await tx.select().from(profileConsent).where(from(profileConsent)))
    if (theirsBy(t.at))
      dropped +=
        (await tx.delete(profileConsent).where(and(from(profileConsent), eq(profileConsent.purpose, t.purpose))))
          .rowCount ?? 0;
  for (const t of await tx.select().from(profileClickIds).where(from(profileClickIds)))
    if (theirsBy(t.capturedAt))
      dropped +=
        (await tx.delete(profileClickIds).where(and(from(profileClickIds), eq(profileClickIds.type, t.type))))
          .rowCount ?? 0;
  const again = async (p: string, of: string[]) => {
    const k = await Known.of(tx, ws, rules, [p]);
    await each(async (e, c) => learn(k, c, p, e.body as Body, config, links(e.body as Body, config)), of);
    await k.flush();
  };
  await again(other, [other]);
  const rest = (
    await tx
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.workspaceId, ws), eq(profiles.mergedInto, root)))
  ).map((p) => p.id);
  if (dropped) await again(root, [root, ...rest]);

  await tx.insert(keptApart).values({ workspaceId: ws, ...pairOf(root, other), by: by.actor, at: now });
  await visitsAgain(tx, ws, [root, other]);
  await touch({ tx, ws }, root);
  await touch({ tx, ws }, other);
  return { id: root, other, events: mine.length, orders };
}

// Two people who look alike and aren't. Nothing joins them after this but a person.
export async function keepApart(by: By & { actor: string }, x: string, y: string): Promise<boolean> {
  const { tx, ws, now } = by;
  const [a, b] = [await hold(tx, ws, x), await hold(tx, ws, y)];
  if (!a || !b || a.root === b.root) return false;
  await tx
    .insert(keptApart)
    .values({ workspaceId: ws, ...pairOf(a.root, b.root), by: by.actor, at: now })
    .onConflictDoNothing();
  return true;
}
