import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  EMPTY_CONFIG,
  eventKey,
  identifiersOf,
  identityRules,
  renamed,
  route,
  sendable,
  system,
  type Id,
} from "@olanva/config";
import { deliveries, events, idHash, identifiers, sourceDays, suppressed, type Tx } from "@olanva/db";
import { keepVisits, type Seen } from "@olanva/insights";
import { Known } from "./known.js";
import { countable, eventTime, learn, links, noBrowserConsent, rowOf, traitsIn } from "./profile.js";
import { orderId, type Body, type NewDelivery, type RouterDeps, type Row, type RouterSource } from "./router.js";

// Routes many events of one workspace with a few statements, where each needs no more than its own
// profile. What takes a decision between people or copies is handed back, to go one at a time:
// two profiles that meet, a link over a limit, a copy to wait for. Those take every event of the same people with them, so nobody's events change order.
// The caller holds the workspace's routing lock.

const key = (i: Id) => `${i.type}\n${i.value}`;

type Item = {
  row: Row;
  body: Body;
  source: RouterSource;
  version: ReturnType<RouterDeps["versions"]["at"]>;
  ids: Id[];
  linking: boolean;
  at: Date;
  profile: string | null;
  counted: boolean;
  deliveries: NewDelivery[];
};

// Groups that share anything: who is in whose.
class Groups {
  private up = new Map<string, string>();
  find(x: string): string {
    let r = x;
    for (let u = this.up.get(r); u !== undefined; u = this.up.get(r)) r = u;
    for (let u = this.up.get(x); u !== undefined && u !== r; u = this.up.get(x)) {
      this.up.set(x, r);
      x = u;
    }
    return r;
  }
  join(a: string, b: string): void {
    const [x, y] = [this.find(a), this.find(b)];
    if (x !== y) this.up.set(x, y);
  }
}

// Returns the rows it left.
export async function routeTogether(
  deps: RouterDeps,
  tx: Tx,
  ws: string,
  rows: Row[],
  sources: Map<string, RouterSource>,
  now: Date,
): Promise<Row[]> {
  let items = rows.map((row): Item => {
    const body = row.body as Body;
    const source = sources.get(row.sourceId)!;
    const version = deps.versions.at(ws, row.receivedAt);
    const config = version?.config;
    return {
      row,
      body,
      source,
      version,
      ids: identifiersOf(body, identityRules(config ?? EMPTY_CONFIG), source.country ?? undefined),
      linking: links(body, config),
      at: eventTime(body, row.receivedAt),
      profile: null,
      counted: false,
      deliveries: [],
    };
  });

  // Queued before its person was erased: dropped and counted, as the collector does (B91).
  const hashes = new Map(items.flatMap((i) => i.ids.map((id) => [key(id), idHash(id.type, id.value)] as const)));
  const erased = await suppressed(tx, ws, [...hashes.values()]);
  if (erased.size) {
    const dropped = new Map<string, number>();
    items = items.filter((i) => {
      if (!i.ids.some((id) => erased.has(hashes.get(key(id))!))) return true;
      dropped.set(i.row.sourceId, (dropped.get(i.row.sourceId) ?? 0) + 1);
      return false;
    });
    const day = now.toISOString().slice(0, 10);
    await tx
      .insert(sourceDays)
      .values([...dropped].map(([sourceId, n]) => ({ workspaceId: ws, sourceId, day, suppressed: n })))
      .onConflictDoUpdate({
        target: [sourceDays.sourceId, sourceDays.day],
        set: { suppressed: sql`${sourceDays.suppressed} + excluded.suppressed` },
      });
  }
  if (!items.length) return [];

  // A repeat of an event id changes nothing, profiles included.
  const eventIds = [...new Set(items.map((i) => i.row.eventId))];
  const before = await tx
    .select({ sourceId: events.sourceId, eventId: events.eventId, counted: events.counted })
    .from(events)
    .where(and(eq(events.workspaceId, ws), sql`${events.eventId} = any(${sql.param(eventIds)}::text[])`));
  const seen = new Set(before.map((e) => `${e.sourceId}\n${e.eventId}`));
  const elsewhere = new Set(before.map((e) => e.eventId));
  const counted = new Set(before.filter((e) => e.counted).map((e) => e.eventId));
  items = items.filter((i) => !seen.has(`${i.row.sourceId}\n${i.row.eventId}`));
  if (!items.length) return [];

  const groups = new Groups();
  const of = (i: Item) => `event\n${i.row.eventId}`;
  for (const i of items) for (const id of i.ids) groups.join(of(i), key(id));
  const careful = new Set<string>();
  const once = new Set<string>();
  for (const i of items) {
    const again = once.has(i.row.eventId);
    once.add(i.row.eventId);
    // A second copy by another source learns who it is about from the first (B375).
    if (again || elsewhere.has(i.row.eventId) || i.version?.config.plan[eventKey(i.body)]?.routeFrom)
      careful.add(of(i));
  }

  // Who each identifier belongs to, locked in one order against a person joining or splitting people.
  const all = [...new Map(items.flatMap((i) => i.ids.map((id) => [key(id), id] as const))).entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, id]) => id);
  const owner = new Map<string, string>();
  if (all.length) {
    const held = await tx.execute<{ type: string; value: string; profile_id: string }>(sql`
      select i.type, i.value, i.profile_id from unnest(${sql.param(all.map((i) => i.type))}::text[], ${sql.param(all.map((i) => i.value))}::text[]) with ordinality x(t, v, n)
      join identifiers i on i.workspace_id = ${ws} and i.type = x.t and i.value = x.v order by x.n for update of i`);
    for (const r of held.rows) owner.set(key(r), r.profile_id);
  }
  // Two identifiers of one person are one group, as what an event may do can hang on what an earlier
  // one by another of their devices said.
  for (const [k, p] of owner) groups.join(k, `profile\n${p}`);

  // How many of each kind the profiles that may gain one have, for D13's limits.
  const gaining = new Set<string>();
  for (const i of items)
    if (i.linking && i.ids.some((id) => !owner.has(key(id))))
      for (const id of i.ids) if (owner.has(key(id))) gaining.add(owner.get(key(id))!);
  const has = new Map<string, number>();
  if (gaining.size) {
    const n = await tx
      .select({ p: identifiers.profileId, type: identifiers.type, n: sql<number>`count(*)::int` })
      .from(identifiers)
      .where(and(eq(identifiers.workspaceId, ws), inArray(identifiers.profileId, [...gaining])))
      .groupBy(identifiers.profileId, identifiers.type);
    for (const r of n) has.set(`${r.p}\n${r.type}`, r.n);
  }

  // Gone through in order without writing, so a group that needs care costs nothing to hand back.
  const isCareful = () => new Set([...careful].map((x) => groups.find(x)));
  for (let marked = -1; marked !== careful.size;) {
    marked = careful.size;
    const out = isCareful();
    const trial = new Map(owner);
    const counts = new Map(has);
    for (const i of items) {
      if (out.has(groups.find(of(i))) || !i.linking || !i.ids.length) continue;
      const owners = new Set(i.ids.map((id) => trial.get(key(id))).filter((p) => p !== undefined));
      if (owners.size > 1) {
        careful.add(of(i));
        continue;
      }
      const target = [...owners][0] ?? `new\n${of(i)}`;
      const limit = identityRules(i.version?.config ?? EMPTY_CONFIG).limit;
      for (const id of i.ids) {
        if (trial.has(key(id))) continue;
        const c = `${target}\n${id.type}`;
        const n = (counts.get(c) ?? 0) + 1;
        // The first of a new profile is always its own.
        if (n > limit(id.type)) careful.add(of(i));
        counts.set(c, n);
        trial.set(key(id), target);
      }
    }
  }
  const out = isCareful();
  const left = items.filter((i) => out.has(groups.find(of(i)))).map((i) => i.row);
  items = items.filter((i) => !out.has(groups.find(of(i))));
  if (!items.length) return left;

  // For real: new profiles, new links, and when each identifier was last seen.
  const made: { id: string; at: Date }[] = [];
  const linked: { id: Id; profile: string; at: Date; eventId: string }[] = [];
  const last = new Map<string, { id: Id; at: Date }>();
  const grew = new Set<string>();
  for (const i of items) {
    if (!i.ids.length) continue;
    const known = i.ids.map((id) => owner.get(key(id))).find((p) => p !== undefined);
    if (!i.linking) {
      i.profile = known ?? null;
      continue;
    }
    i.profile = known ?? randomUUID();
    if (!known) made.push({ id: i.profile, at: i.row.receivedAt });
    for (const id of i.ids) {
      const k = key(id);
      if (!owner.has(k)) {
        owner.set(k, i.profile);
        linked.push({ id, profile: i.profile, at: i.at, eventId: i.row.eventId });
        if (known) grew.add(i.profile);
      }
      const l = last.get(k);
      // An event the platform made isn't the person being seen.
      if (!system(i.body) && (!l || l.at < i.at)) last.set(k, { id, at: i.at });
    }
  }
  const times = (l: Date[]) => sql`${sql.param(l.map((d) => d.toISOString()))}::timestamptz[]`;
  const texts = (l: string[]) => sql`${sql.param(l)}::text[]`;
  const uuids = (l: string[]) => sql`${sql.param(l)}::uuid[]`;
  if (made.length)
    await tx.execute(
      sql`insert into profiles (id, workspace_id, created_at) select x.id, ${ws}, x.at from unnest(${uuids(made.map((m) => m.id))}, ${times(made.map((m) => m.at))}) with ordinality x(id, at, n) order by x.n`,
    );
  if (linked.length)
    await tx.execute(sql`insert into identifiers (workspace_id, type, value, profile_id, first_seen, last_seen, event_id)
      select ${ws}, t, v, p, a, a, e from unnest(${texts(linked.map((l) => l.id.type))}, ${texts(linked.map((l) => l.id.value))}, ${uuids(linked.map((l) => l.profile))}, ${times(linked.map((l) => l.at))}, ${texts(linked.map((l) => l.eventId))}) x(t, v, p, a, e)`);
  const lasts = [...last.values()];
  if (lasts.length)
    await tx.execute(sql`update identifiers i set last_seen = x.a from unnest(${texts(lasts.map((l) => l.id.type))}, ${texts(lasts.map((l) => l.id.value))}, ${times(lasts.map((l) => l.at))}) x(t, v, a)
      where i.workspace_id = ${ws} and i.type = x.t and i.value = x.v and i.last_seen < x.a`);

  // What each profile learns, in the order the events came, and where each event goes.
  const linkers = items.filter((i) => i.profile);
  const rules = identityRules(items.at(-1)!.version?.config ?? EMPTY_CONFIG);
  const k = await Known.of(
    tx,
    ws,
    rules,
    [...new Set(linkers.map((i) => i.profile!))],
    [...new Set(linkers.filter((i) => i.linking).flatMap((i) => traitsIn(i.body)))],
  );
  for (const p of grew) k.touch(p);
  for (const i of items) {
    const config = i.version?.config;
    if (i.profile) {
      learn(k, { source: i.source, at: i.at, receivedAt: i.row.receivedAt }, i.profile, i.body, config, i.linking);
      // One copy of an event id counts, whichever source it came by (D25).
      if (i.linking && countable(i.body) && !counted.has(i.row.eventId)) {
        i.counted = true;
        k.count(i.profile, rowOf(i.body, config, i.source, i.at));
      }
    }
    i.deliveries = deliveriesOf(deps, i, now, () => (i.profile ? k.granted(i.profile) : []));
  }
  await k.flush();
  await keepVisits(
    tx,
    ws,
    items.flatMap((i) => visitOf(i.source, i.body, i.profile, i.row.receivedAt)),
  );

  const inserted = await tx.execute<{ id: string; n: string }>(sql`
    insert into events (workspace_id, source_id, event_id, received_at, type, name, anonymous_id, user_id, own_origin, order_id, ephemeral, config_version, profile_id, counted, body)
    select ${ws}, x.source, x.event, x.at, x.type, x.name, x.anon, x.usr, x.own, x.ord, x.eph, x.ver, x.prof, x.cnt, x.body::jsonb
    from unnest(${uuids(items.map((i) => i.row.sourceId))}, ${texts(items.map((i) => i.row.eventId))}, ${times(items.map((i) => i.row.receivedAt))}, ${texts(items.map((i) => String(i.body["type"])))},
      ${sql.param(items.map((i) => (i.body["type"] === "track" ? String(i.body["event"]) : null)))}::text[], ${sql.param(items.map((i) => i.body["anonymousId"] ?? null))}::text[], ${sql.param(items.map((i) => i.body["userId"] ?? null))}::text[],
      ${sql.param(items.map((i) => i.row.ownOrigin))}::boolean[], ${sql.param(items.map((i) => orderId(i.body)))}::text[], ${sql.param(items.map((i) => i.body["context"]?.ephemeral === true))}::boolean[],
      ${sql.param(items.map((i) => i.version?.version ?? null))}::int[], ${sql.param(items.map((i) => i.profile))}::uuid[], ${sql.param(items.map((i) => i.counted))}::boolean[], ${texts(items.map((i) => JSON.stringify(i.body)))})
      with ordinality x(source, event, at, type, name, anon, usr, own, ord, eph, ver, prof, cnt, body, n) order by x.n
    returning id, event_id as n`);
  const rowOfEvent = new Map(inserted.rows.map((r) => [r.n, Number(r.id)]));

  const wanted = items.flatMap((i) => i.deliveries.map((d) => ({ ...d, eventRow: rowOfEvent.get(i.row.eventId)! })));
  const active = wanted.filter((d) => d.status !== "skipped");
  const won = new Set<string>();
  const one = (d: { eventId: string; destination: string; path: string }) =>
    `${d.eventId}\n${d.destination}\n${d.path}`;
  for (const part of parts(active))
    for (const d of await tx
      .insert(deliveries)
      .values(part)
      .onConflictDoNothing()
      .returning({ eventId: deliveries.eventId, destination: deliveries.destination, path: deliveries.path }))
      won.add(one(d));
  // Another copy of the event got there first (B30).
  const lost = active
    .filter((d) => !won.has(one(d)))
    .map((d): NewDelivery => ({ ...d, status: "skipped", skipReason: "duplicate", nextAt: null }));
  for (const part of parts([...wanted.filter((d) => d.status === "skipped"), ...lost]))
    await tx.insert(deliveries).values(part);
  return left;
}

// An event on the site by someone who can be told from another is part of a visit (B247). One the
// platform made isn't something they did, nor is the record of an answer to the banner.
export function visitOf(source: Pick<RouterSource, "type">, body: Body, profile: string | null, at: Date): Seen[] {
  const person = profile ?? (typeof body["anonymousId"] === "string" ? body["anonymousId"] : null);
  // By a chat and not by the site, as an app said, and when it said (B355).
  const arrived = source.type === "connector" && body["context"]?.["arrived"] === true;
  if (arrived) at = new Date(Math.min(eventTime(body, at).getTime(), at.getTime()));
  return (source.type === "browser" || arrived) &&
    person &&
    body["type"] !== "consent" &&
    body["context"]?.ephemeral !== true &&
    !system(body)
    ? [{ person, at, body }]
    : [];
}

// A statement takes 65,535 values, and a delivery has 18.
function* parts<T>(list: T[], size = 2_000): Generator<T[]> {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

// Where one event goes by its version's rules, and why not (prd/architecture.md, Router order).
function deliveriesOf(deps: RouterDeps, i: Item, now: Date, choices: () => string[]): NewDelivery[] {
  const { version, body, row, source } = i;
  // A consent record only updates the profile.
  if (!version || body["type"] === "consent") return [];
  // B58: an event no browser collected goes by its profile's choices.
  const granted = new Set<string>([
    "necessary",
    ...(noBrowserConsent(body) ? choices() : (body["context"].consent.purposes as string[])),
  ]);
  const out: NewDelivery[] = [];
  for (const [destination, d] of Object.entries(version.config.destinations)) {
    // Undefined when a plugin did not load (D30). Its events still route and wait at delivery.
    const module = deps.catalogue[d.module] as (typeof deps.catalogue)[string] | undefined;
    const routed = route(d, module, body, source);
    if ("skip" in routed) continue;
    const { rule } = routed;
    const path = rule.path ?? module?.defaultPath ?? "server";
    for (const p of path === "both" ? (["server", "browser"] as const) : [path]) {
      const base = {
        workspaceId: row.workspaceId,
        eventRow: 0,
        eventId: row.eventId,
        destination,
        path: p,
        status: "pending",
        configVersion: version.version,
        createdAt: now,
        updatedAt: now,
      } satisfies NewDelivery;
      const skip = (skipReason: string) => out.push({ ...base, status: "skipped", skipReason, nextAt: null });
      const missing = d.purposes.filter((x) => !granted.has(x));
      if (missing.length) skip(`consent not granted for ${missing.join(", ")}`);
      else if (p === "server") out.push({ ...base, nextAt: now });
      else if (source.type !== "browser") skip("no browser for a server event");
      // The page checks the same condition, so a browser copy that fails it never fires (D21).
      else if (!sendable(rule, renamed(body, rule))) skip("condition");
      else out.push(base);
    }
  }
  return out;
}
