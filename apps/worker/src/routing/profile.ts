import { and, asc, eq, inArray, like, or, sql } from "drizzle-orm";
import { ID_TYPE as TYPE, identifiersOf, identityRules, system, type Config, type Id, type IdentityRules } from "@olanva/config";
import { events, identifiers, ingestQueue, keptApart, profileClickIds, profileConsent, profiles, refusedLinks, rollups, traits, type Tx } from "@olanva/db";
import { commerce, deriveEventId } from "@olanva/spec";

// Router steps 3 and 4 (prd/architecture.md, Router order): resolve an event's identifiers to a
// profile under D13's rules, then keep what the profile learns from it.

type Body = Record<string, any>;
type Source = { id: string; name: string; type: string; country: string | null; currency: string | null };

const DEFAULT_PURPOSES = ["analytics", "marketing", "personalization"];

// When the event happened: its own timestamp, never later than it arrived, so a wrong browser
// clock cannot pin a trait or a choice into the future.
export function eventTime(body: Body, receivedAt: Date): Date {
  const t = Date.parse(String(body["timestamp"] ?? ""));
  return Number.isFinite(t) && t < receivedAt.getTime() ? new Date(t) : receivedAt;
}

// An event the platform made, such as Profile Merged. Not something the person did.

// D31: what the person chose, as purpose and granted. An answer (the SDK's CMP adapters mark
// one, and a server or API caller says so) covers every purpose. An opt-out alone (GPC, a GPP
// US opt-out) denies only what it names, since the rest is a default.
function choices(body: Body, all: readonly string[]): [string, boolean][] {
  const consent = body["context"]?.["consent"];
  if (!Array.isArray(consent?.["purposes"])) return [];
  if (consent["signals"]?.["answered"] === true) return all.map((p) => [p, consent["purposes"].includes(p)]);
  const out = consent["signals"]?.["optedOut"];
  return Array.isArray(out) ? all.filter((p) => out.includes(p)).map((p) => [p, false]) : [];
}

// B58: an event no browser collected carries no consent of its own.
export const noBrowserConsent = (body: Body) => !Array.isArray(body["context"]?.["consent"]?.["purposes"]);

export type Ctx = { tx: Tx; ws: string; rules: IdentityRules; at: Date; eventId: string; source: Source; receivedAt: Date };

// Resolves the event's identifiers to the profile of its highest priority identifier, linking
// and merging where the limits allow (D13). lookup: find a profile without linking anything.
export async function resolve(c: Ctx, ids: Id[], lookup: boolean): Promise<string | null> {
  if (ids.length === 0) return null;
  const { tx, ws } = c;
  const key = (i: Id) => `${i.type}\n${i.value}`;
  const rows = await tx
    .select()
    .from(identifiers)
    .where(and(eq(identifiers.workspaceId, ws), or(...ids.map((i) => and(eq(identifiers.type, i.type), eq(identifiers.value, i.value))))))
    .for("update");
  const owner = new Map(rows.map((r) => [key(r), r.profileId]));
  if (lookup) return ids.map((i) => owner.get(key(i))).find(Boolean) ?? null;

  // The profile the event joins: that of its highest priority identifier already known.
  const via = ids.find((i) => owner.has(key(i)));
  let target = via ? owner.get(key(via))! : await create(c, ids[0]!);
  if (!via) owner.set(key(ids[0]!), target);
  const counts = (p: string) => countsOf(tx, ws, p);
  // The profile the event's strongest identifier was refused from, whose refusal is recorded.
  let refusedFrom: string | undefined;

  for (const id of ids) {
    const has = owner.get(key(id));
    if (has === target || (refusedFrom && has === refusedFrom)) continue;
    if (!has) {
      const n = (await counts(target)).get(id.type) ?? 0;
      if (n < c.rules.limit(id.type)) {
        await tx.insert(identifiers).values({ workspaceId: ws, type: id.type, value: id.value, profileId: target, firstSeen: c.at, lastSeen: c.at, eventId: c.eventId });
        await touch(c, target);
        owner.set(key(id), target);
        continue;
      }
      await refuse(c, via ?? ids[0]!, id, `a profile keeps at most ${c.rules.limit(id.type)} ${id.type}`);
      // The event still resolves by its highest priority identifier, so that one gets a profile of
      // its own, and the event's other new identifiers join it there, not the profile it was
      // refused from: a second person's email never lands on the first's profile.
      if (id === ids[0]) {
        refusedFrom = target;
        target = await create(c, id);
        owner.set(key(id), target);
      }
      continue;
    }
    // Two people someone told apart stay two (B279).
    if (await areApart(tx, ws, target, has)) {
      await refuse(c, via ?? ids[0]!, id, "someone said these are two people");
      continue;
    }
    // Two profiles: one, if together they keep within every limit.
    const [a, b] = [await counts(target), await counts(has)];
    const over = [...new Set([...a.keys(), ...b.keys()])].find((t) => (a.get(t) ?? 0) + (b.get(t) ?? 0) > c.rules.limit(t));
    if (over) {
      await refuse(c, via ?? ids[0]!, id, `the two profiles together would have more than ${c.rules.limit(over)} ${over}`);
      continue;
    }
    const kept = await merge(c, target, has);
    for (const [k, p] of owner) if (p === target || p === has) owner.set(k, kept);
    target = kept;
  }
  await tx
    .update(identifiers)
    .set({ lastSeen: sql`greatest(${identifiers.lastSeen}, ${c.at})` })
    .where(and(eq(identifiers.workspaceId, ws), or(...ids.filter((i) => owner.has(key(i))).map((i) => and(eq(identifiers.type, i.type), eq(identifiers.value, i.value))))));
  return owner.get(key(ids[0]!)) ?? null;
}

async function create(c: Ctx, id: Id): Promise<string> {
  const [p] = await c.tx.insert(profiles).values({ workspaceId: c.ws, createdAt: c.receivedAt }).returning({ id: profiles.id });
  await c.tx.insert(identifiers).values({ workspaceId: c.ws, type: id.type, value: id.value, profileId: p!.id, firstSeen: c.at, lastSeen: c.at, eventId: c.eventId });
  return p!.id;
}

async function countsOf(tx: Tx, ws: string, profile: string): Promise<Map<string, number>> {
  const rows = await tx
    .select({ type: identifiers.type, n: sql<number>`count(*)::int` })
    .from(identifiers)
    .where(and(eq(identifiers.workspaceId, ws), eq(identifiers.profileId, profile)))
    .groupBy(identifiers.type);
  return new Map(rows.map((r) => [r.type, r.n]));
}

export const pairOf = (x: string, y: string) => (x < y ? { a: x, b: y } : { a: y, b: x });
async function areApart(tx: Tx, ws: string, x: string, y: string): Promise<boolean> {
  const { a, b } = pairOf(x, y);
  return (await tx.select({ a: keptApart.a }).from(keptApart).where(and(eq(keptApart.workspaceId, ws), eq(keptApart.a, a), eq(keptApart.b, b)))).length > 0;
}

// B72: recorded once per pair, whichever side the event met first, counted each time it comes back.
async function refuse(c: Ctx, x: Id, y: Id, reason: string): Promise<void> {
  const [a, b] = `${x.type}\n${x.value}` < `${y.type}\n${y.value}` ? [x, y] : [y, x];
  await c.tx
    .insert(refusedLinks)
    .values({ workspaceId: c.ws, aType: a.type, aValue: a.value, bType: b.type, bValue: b.value, reason, firstEventId: c.eventId, lastSeenAt: c.receivedAt })
    .onConflictDoUpdate({
      target: [refusedLinks.workspaceId, refusedLinks.aType, refusedLinks.aValue, refusedLinks.bType, refusedLinks.bValue],
      set: { count: sql`${refusedLinks.count} + 1`, reason, lastSeenAt: c.receivedAt },
    });
}

// The older profile absorbs the newer (B74): identifiers, traits by B75, the latest consent
// choice and click id of each kind, and summed rollups. Then Profile Merged goes out (B77).
export async function merge(c: Ctx, x: string, y: string): Promise<string> {
  const { tx, ws } = c;
  const both = await tx.select().from(profiles).where(and(eq(profiles.workspaceId, ws), inArray(profiles.id, [x, y]))).orderBy(asc(profiles.seq));
  const [kept, gone] = [both[0]!.id, both[1]!.id];
  const of = <T extends { workspaceId: unknown; profileId: unknown }>(t: T) => and(eq(t.workspaceId as never, ws), eq(t.profileId as never, gone));

  await tx.update(identifiers).set({ profileId: kept }).where(of(identifiers));

  const moved = await tx.select().from(traits).where(of(traits));
  for (const t of moved) if (!CAMPAIGN.test(t.name)) await keepTrait(c, kept, t.name, t.value, t.source, t.at);
  // B216: a campaign set moves whole, the earlier first and the later last.
  for (const prefix of ["first_utm_", "last_utm_"]) {
    const set = moved.filter((t) => t.name.startsWith(prefix));
    if (set.length) await keepCampaign(c, kept, prefix, Object.fromEntries(set.map((t) => [t.name.slice(prefix.length), t.value as string])), set[0]!.source, set[0]!.at);
  }
  await tx.delete(traits).where(of(traits));

  await tx.execute(sql`insert into profile_consent (workspace_id, profile_id, purpose, granted, source, at)
    select workspace_id, ${kept}, purpose, granted, source, at from profile_consent where workspace_id = ${ws} and profile_id = ${gone}
    on conflict (workspace_id, profile_id, purpose) do update set granted = excluded.granted, source = excluded.source, at = excluded.at
    where excluded.at > profile_consent.at`);
  await tx.delete(profileConsent).where(of(profileConsent));

  await tx.execute(sql`insert into profile_click_ids (workspace_id, profile_id, type, value, captured_at)
    select workspace_id, ${kept}, type, value, captured_at from profile_click_ids where workspace_id = ${ws} and profile_id = ${gone}
    on conflict (workspace_id, profile_id, type) do update set value = excluded.value, captured_at = excluded.captured_at
    where excluded.captured_at > profile_click_ids.captured_at`);
  await tx.delete(profileClickIds).where(of(profileClickIds));

  await tx.execute(sql`insert into rollups (workspace_id, profile_id, event, day, dims, currency, count, value_sum)
    select workspace_id, ${kept}, event, day, dims, currency, count, value_sum from rollups where workspace_id = ${ws} and profile_id = ${gone}
    on conflict (workspace_id, profile_id, event, day, dims, currency) do update set count = rollups.count + excluded.count, value_sum = rollups.value_sum + excluded.value_sum`);
  await tx.delete(rollups).where(of(rollups));

  // Whoever was told apart from the absorbed one is apart from the survivor.
  const apart = await tx.delete(keptApart).where(and(eq(keptApart.workspaceId, ws), or(eq(keptApart.a, gone), eq(keptApart.b, gone)))).returning();
  const still = apart.map((r) => ({ ...r, ...pairOf(kept, r.a === gone ? r.b : r.a) })).filter((r) => r.a !== r.b);
  if (still.length) await tx.insert(keptApart).values(still).onConflictDoNothing();

  // One hop from any absorbed id to the survivor.
  await tx.update(profiles).set({ mergedInto: kept, updatedAt: sql`now()` }).where(and(eq(profiles.workspaceId, ws), or(eq(profiles.id, gone), eq(profiles.mergedInto, gone))));
  await touch(c, kept);

  // Keyed so destinations can tell profiles apart: the survivor's user id, else one of its anonymous
  // ids, else the profile id as delivery uses for a person known only by email or CRM id.
  const ids = await tx.select().from(identifiers).where(and(eq(identifiers.workspaceId, ws), eq(identifiers.profileId, kept), inArray(identifiers.type, ["user_id", "anonymous_id"])));
  const userId = ids.find((i) => i.type === "user_id")?.value;
  const anonymousId = ids.find((i) => i.type === "anonymous_id")?.value;
  const eventId = deriveEventId(ws, "Profile Merged", gone);
  await tx.insert(ingestQueue).values({
    workspaceId: ws,
    sourceId: c.source.id,
    eventId,
    receivedAt: c.receivedAt,
    body: {
      type: "track",
      event: "Profile Merged",
      messageId: eventId,
      timestamp: c.at.toISOString(),
      ...(userId && { userId }),
      ...(anonymousId && { anonymousId }),
      ...(!userId && !anonymousId && { anonymousId: kept }),
      properties: { profileId: kept, mergedProfileId: gone },
      context: { library: { name: "olanva" } },
    },
    ownOrigin: null,
  });
  return kept;
}

// B75: a source higher in the trait's priority wins, else the later value.
async function keepTrait(c: Ctx, profile: string, name: string, value: unknown, source: string, at: Date): Promise<void> {
  const { tx, ws, rules } = c;
  const [cur] = await tx.select().from(traits).where(and(eq(traits.workspaceId, ws), eq(traits.profileId, profile), eq(traits.name, name))).for("update");
  if (cur) {
    const [mine, theirs] = [rules.standing(name, source), rules.standing(name, cur.source)];
    if (mine > theirs || (mine === theirs && at < cur.at)) return;
  }
  await tx
    .insert(traits)
    .values({ workspaceId: ws, profileId: profile, name, value: value as object, source, at })
    .onConflictDoUpdate({ target: [traits.workspaceId, traits.profileId, traits.name], set: { value: value as object, source, at } });
  if (!cur || JSON.stringify(cur.value) !== JSON.stringify(value)) await touch(c, profile);
}

const CAMPAIGN = /^(first|last)_utm_/;

// B216: a campaign set written whole, replacing the profile's when it is earlier (first) or not
// older (last), so a set never mixes two visits.
async function keepCampaign(c: Ctx, profile: string, prefix: string, set: Record<string, string>, source: string, at: Date): Promise<void> {
  const { tx, ws } = c;
  const mine = and(eq(traits.workspaceId, ws), eq(traits.profileId, profile), like(traits.name, `${prefix}%`));
  const [held] = await tx.select({ at: traits.at }).from(traits).where(mine).limit(1).for("update");
  if (held && (prefix === "first_utm_" ? at >= held.at : at < held.at)) return;
  await tx.delete(traits).where(mine);
  await tx.insert(traits).values(Object.entries(set).map(([k, v]) => ({ workspaceId: ws, profileId: profile, name: `${prefix}${k}`, value: v as unknown as object, source, at })));
  await touch(c, profile);
}

// The profile changed, for the warehouse's profiles table (B104).
export async function touch(c: Pick<Ctx, "tx" | "ws">, profile: string): Promise<void> {
  await c.tx.update(profiles).set({ updatedAt: sql`now()` }).where(and(eq(profiles.workspaceId, c.ws), eq(profiles.id, profile)));
}

// Whether an event may link anything: its visitor allowed being remembered, or no browser asked.
export function links(body: Body, config: Config | undefined): boolean {
  const purposes = body["context"]?.["consent"]?.["purposes"];
  return body["type"] !== "consent" && (!Array.isArray(purposes) || purposes.includes(config?.identity?.purpose ?? "analytics"));
}

// The daily row an event adds one to (D25), by its own day. Counted by the properties the config
// promotes for the event, as JSON with sorted keys, so a rule can filter by them.
export function rowOf(body: Body, config: Config | undefined, source: Pick<Source, "currency">, at: Date): { event: string; day: string; dims: string; currency: string; value: number } {
  const event = String(body["event"]);
  const paid = commerce(body["properties"] ?? {}).value ?? 0;
  const props = (body["properties"] ?? {}) as Record<string, unknown>;
  const promoted = [...(config?.rollups?.[event] ?? [])].sort();
  return {
    event,
    day: at.toISOString().slice(0, 10),
    dims: promoted.length ? JSON.stringify(Object.fromEntries(promoted.map((p) => [p, props[p] === undefined || props[p] === null ? null : String(props[p]).slice(0, 500)]))) : "",
    // Kept as it was paid, and changed to another currency only when it is read (D39).
    currency: (typeof props["currency"] === "string" && props["currency"].trim().slice(0, 10).toUpperCase()) || source.currency || "",
    // Some write money given back as a minus and some don't (B269).
    value: event === "Order Refunded" ? Math.abs(paid) : paid,
  };
}

// What a profile keeps from one of its events: choices, details, campaigns and ad clicks. Learning
// the same event again changes nothing, so a split can go through them once more (B279).
export async function learn(c: Ctx, profile: string, body: Body, config: Config | undefined, linking: boolean): Promise<void> {
  const { tx, ws, source, at, receivedAt } = c;
  // The time of the choice when known, never later than the event.
  const given = Date.parse(body["context"]?.["consent"]?.["at"]);
  const when = Number.isFinite(given) && given < at.getTime() ? new Date(given) : at;
  const all = config?.consent?.purposes ?? DEFAULT_PURPOSES;
  const record = (p: string, granted: boolean, by: string, t: Date) =>
    tx.execute(sql`insert into profile_consent (workspace_id, profile_id, purpose, granted, source, at)
      values (${ws}, ${profile}, ${p}, ${granted}, ${by}, ${t})
      on conflict (workspace_id, profile_id, purpose) do update set granted = excluded.granted, source = excluded.source, at = excluded.at
      where excluded.at >= profile_consent.at`);
  for (const [p, granted] of choices(body, all)) await record(p, granted, source.type === "browser" ? "browser" : "api", when);
  // B59: a connector's record field grants or denies only its own purpose, under the source's
  // name, as of when the field changed (never later than the event arrived).
  const changes = source.type === "connector" ? body["context"]?.["sourceConsent"] : undefined;
  if (Array.isArray(changes)) {
    for (const x of changes) {
      const t = Date.parse(x?.at);
      if (all.includes(x?.purpose) && typeof x.granted === "boolean" && Number.isFinite(t)) await record(x.purpose, x.granted, source.name, new Date(Math.min(t, receivedAt.getTime())));
    }
  }
  if (!linking) return;

  // Traits from identify, and a group's as group.<name>.
  const t = body["traits"];
  if (t && typeof t === "object" && (body["type"] === "identify" || body["type"] === "group")) {
    const prefix = body["type"] === "group" ? "group." : "";
    if (prefix) await keepTrait(c, profile, "group.id", String(body["groupId"]), source.name, at);
    for (const [k, v] of Object.entries(t as Body).slice(0, 200)) if (v !== undefined && v !== null) await keepTrait(c, profile, `${prefix}${k}`.slice(0, 100), v, source.name, at);
  }

  // B216: the first and the latest campaign, each written as one set.
  const campaign = campaignOf(body);
  if (campaign) for (const prefix of ["first_utm_", "last_utm_"]) await keepCampaign(c, profile, prefix, campaign, source.name, at);

  // D27: the latest click id of each kind, with when it was captured.
  const clicks = body["context"]?.["clickIds"];
  const seen = body["context"]?.["clickSeen"] ?? {};
  if (clicks && typeof clicks === "object") {
    for (const [type, value] of Object.entries(clicks as Body)) {
      if (typeof value !== "string" || !TYPE.test(type)) continue;
      // A file or an app names a click it kept, not when it was made, and never the sale's time (B264).
      if (body["context"]?.["connector"] && !Number.isFinite(seen[type])) continue;
      const captured = Number.isFinite(seen[type]) && seen[type] <= receivedAt.getTime() ? new Date(seen[type]) : at;
      await tx.execute(sql`insert into profile_click_ids (workspace_id, profile_id, type, value, captured_at)
        values (${ws}, ${profile}, ${type}, ${value.slice(0, 500)}, ${captured})
        on conflict (workspace_id, profile_id, type) do update set value = excluded.value, captured_at = excluded.captured_at
        where excluded.captured_at >= profile_click_ids.captured_at`);
    }
  }
}

// Router step 3 and 4 for one event: its profile, then what the profile learns from it.
// copy: this event's row. A rollup counts one copy of an event id, so a browser and server
// pair (D8) is one order whichever copy links first.
export async function profileStep(tx: Tx, ws: string, config: Config | undefined, body: Body, source: Source, eventId: string, receivedAt: Date, copy: number): Promise<string | null> {
  const rules = identityRules(config ?? ({} as Config));
  const at = eventTime(body, receivedAt);
  const c: Ctx = { tx, ws, rules, at, eventId, source, receivedAt };
  const ids = identifiersOf(body, rules, source.country ?? undefined);
  // Without the identity purpose nothing links, and a consent record only finds its profile. A
  // choice still reaches a profile the event's identifiers already have (D31). A page-scoped id
  // is never an identifier, but the event's user id or email still links.
  const linking = links(body, config);
  const profile = await resolve(c, ids, !linking);
  if (!profile) return null;

  await learn(c, profile, body, config, linking);
  if (!linking) return profile;

  // D25: the daily rollup, by the event's own day.
  const [counted] =
    body["type"] === "track" ? await tx.select({ id: events.id }).from(events).where(and(eq(events.workspaceId, ws), eq(events.eventId, eventId), eq(events.counted, true))).limit(1) : [];
  if (body["type"] === "track" && typeof body["event"] === "string" && !system(body) && !counted) {
    await tx.update(events).set({ counted: true }).where(eq(events.id, copy));
    const r = rowOf(body, config, source, at);
    await tx.execute(sql`insert into rollups (workspace_id, profile_id, event, day, dims, currency, count, value_sum)
      values (${ws}, ${profile}, ${r.event}, ${r.day}, ${r.dims}, ${r.currency}, 1, ${r.value})
      on conflict (workspace_id, profile_id, event, day, dims, currency) do update set count = rollups.count + 1, value_sum = rollups.value_sum + excluded.value_sum`);
  }
  return profile;
}

const UTM: Record<string, string> = { utm_source: "source", utm_medium: "medium", utm_campaign: "campaign", utm_term: "term", utm_content: "content" };

// The campaign a track or page event came with, as trait names without their prefix:
// context.campaign, or else the utm_ parameters of its page address.
function campaignOf(body: Body): Record<string, string> | undefined {
  if (body["type"] !== "track" && body["type"] !== "page") return undefined;
  const out: Record<string, string> = {};
  const given = body["context"]?.["campaign"];
  if (given && typeof given === "object") {
    for (const [k, name] of [["source", "source"], ["medium", "medium"], ["name", "campaign"], ["term", "term"], ["content", "content"]] as const)
      if (typeof given[k] === "string" && given[k]) out[name] = given[k].slice(0, 500);
  } else {
    const page = body["context"]?.["page"] ?? {};
    const search = typeof page["search"] === "string" ? page["search"] : typeof page["url"] === "string" ? (URL.parse(page["url"])?.search ?? "") : "";
    for (const [k, v] of new URLSearchParams(search)) if (UTM[k] && v) out[UTM[k]] = v.slice(0, 500);
  }
  return Object.keys(out).length ? out : undefined;
}

// The profile an event's identifiers have now, without linking anything.
export async function profileOf(tx: Tx, ws: string, config: Config, body: Body, country: string | undefined): Promise<string | null> {
  const ids = identifiersOf(body, identityRules(config), country);
  if (ids.length === 0) return null;
  const rows = await tx
    .select()
    .from(identifiers)
    .where(and(eq(identifiers.workspaceId, ws), or(...ids.map((i) => and(eq(identifiers.type, i.type), eq(identifiers.value, i.value))))));
  // The highest priority identifier known, as the router resolves it.
  for (const i of ids) {
    const r = rows.find((x) => x.type === i.type && x.value === i.value);
    if (r) return r.profileId;
  }
  return null;
}

// D31: the purposes a profile's latest choices grant. None recorded means necessary only.
export async function profilePurposes(tx: Tx, ws: string, profile: string | null): Promise<string[]> {
  if (!profile) return [];
  const rows = await tx.select({ purpose: profileConsent.purpose }).from(profileConsent).where(and(eq(profileConsent.workspaceId, ws), eq(profileConsent.profileId, profile), eq(profileConsent.granted, true)));
  return rows.map((r) => r.purpose);
}
