import type { MatchPair, Matching, Tie } from "@olanva/api-types";
import { joinPeople, keepApart, splitPerson, type Split } from "@olanva/people";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { ID_TYPE } from "@olanva/config";
import { events, sources, type Tx } from "@olanva/db";
import { reportingCurrency } from "@olanva/insights";
import { audit } from "./audit.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { published } from "./published.js";
import { body } from "./body.js";
import { kept, labels, MONEY } from "./profiles.js";

const uuid = z.uuid();
const pair = z.strictObject({ a: uuid, b: uuid });
// How many pairs are worth a person's time at once.
const SHOWN = 20;

// Why two people may be one. Only ever shown, never acted on (D13).
export type Why = { kind: "email" | "phone" | "id" | "browser"; value: string } | { kind: "name"; value: string };

// Two profiles of one person, most likely: those a limit kept from joining, and those with the same
// name where nothing else speaks against it. Never two that someone told apart.
async function alike(tx: Tx, ws: string): Promise<{ a: string; b: string; why: Why }[]> {
  const refused = (
    await tx.execute<{ a: string; b: string; type: string; value: string }>(sql`
      select distinct on (1, 2) least(x.profile_id, y.profile_id)::text as a, greatest(x.profile_id, y.profile_id)::text as b,
        case when r.a_type in ('email', 'phone') then r.a_type when r.b_type in ('email', 'phone') then r.b_type else r.a_type end as type,
        case when r.a_type in ('email', 'phone') then r.a_value when r.b_type in ('email', 'phone') then r.b_value else r.a_value end as value
      from refused_links r
      join identifiers x on x.workspace_id = r.workspace_id and x.type = r.a_type and x.value = r.a_value
      join identifiers y on y.workspace_id = r.workspace_id and y.type = r.b_type and y.value = r.b_value
      where r.workspace_id = ${ws} and x.profile_id <> y.profile_id
        and not exists (select 1 from kept_apart k where k.workspace_id = ${ws} and k.a = least(x.profile_id, y.profile_id) and k.b = greatest(x.profile_id, y.profile_id))
      order by 1, 2, (r.a_type = 'anonymous_id' or r.b_type = 'anonymous_id'), r.last_seen_at desc
      limit 200`)
  ).rows.map((r) => ({
    a: r.a,
    b: r.b,
    why: {
      kind: r.type === "email" || r.type === "phone" ? r.type : r.type === "anonymous_id" ? "browser" : "id",
      value: r.value,
    } as Why,
  }));
  // The same full name, where one has no email, or both emails start alike, such as at work and at home.
  const named = (
    await tx.execute<{ a: string; b: string; name: string }>(sql`
      with n as (
        select t.profile_id, lower(regexp_replace(trim(coalesce(max(t.value #>> '{}') filter (where t.name = 'name'),
          concat_ws(' ', max(t.value #>> '{}') filter (where t.name in ('first_name', 'firstName')), max(t.value #>> '{}') filter (where t.name in ('last_name', 'lastName'))))), '\\s+', ' ', 'g')) as name
        from traits t where t.workspace_id = ${ws} and t.name in ('name', 'first_name', 'last_name', 'firstName', 'lastName') group by 1
      ), same as (select name from n where name like '_% _%' group by name having count(*) between 2 and 4 limit 500),
      who as (
        select n.profile_id, n.name, (select array_agg(split_part(split_part(i.value, '@', 1), '+', 1)) from identifiers i where i.workspace_id = ${ws} and i.profile_id = n.profile_id and i.type = 'email') as mail
        from n join same using (name)
      )
      select x.profile_id::text as a, y.profile_id::text as b, x.name from who x join who y on y.name = x.name and x.profile_id < y.profile_id
      where (x.mail is null or y.mail is null or x.mail && y.mail)
        and not exists (select 1 from kept_apart k where k.workspace_id = ${ws} and k.a = x.profile_id and k.b = y.profile_id)
      limit 200`)
  ).rows.map((r) => ({ a: r.a, b: r.b, why: { kind: "name", value: r.name } as Why }));
  const rank = (w: Why) => ["email", "phone", "id", "name", "browser"].indexOf(w.kind);
  const seen = new Set<string>();
  return [...refused, ...named]
    .sort((x, y) => rank(x.why) - rank(y.why))
    .filter((p) => !seen.has(p.a + p.b) && seen.add(p.a + p.b));
}

// Each person as a card shows them: what to call them, what they are worth and when they were here.
async function cards(tx: Tx, ws: string, ids: string[]) {
  if (!ids.length) return { currency: null, people: new Map<string, never>() };
  const { currency } = await reportingCurrency(tx, ws);
  const list = sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );
  const [names, worth, seen] = [
    await labels(tx, ws, ids),
    await tx.execute<{
      id: string;
      spent: number;
      orders: number;
    }>(sql`select r.profile_id::text as id, coalesce(sum(${kept(ws, currency)}), 0)::float8 as spent, coalesce(sum(r.count) filter (where r.event <> 'Order Refunded'), 0)::int as orders
      from rollups r where r.workspace_id = ${ws} and r.profile_id in (${list}) and r.event in ${MONEY} group by 1`),
    await tx.execute<{
      id: string;
      at: string;
      emails: string[] | null;
      browsers: number;
    }>(sql`select i.profile_id::text as id, max(i.last_seen) as at, array_agg(i.value order by i.value) filter (where i.type = 'email') as emails, count(*) filter (where i.type = 'anonymous_id')::int as browsers
      from identifiers i where i.workspace_id = ${ws} and i.profile_id in (${list}) group by 1`),
  ];
  return {
    currency,
    people: new Map(
      names.map((n) => {
        const w = worth.rows.find((r) => r.id === n.id);
        const s = seen.rows.find((r) => r.id === n.id);
        return [
          n.id,
          {
            ...n,
            emails: s?.emails ?? [],
            browsers: s?.browsers ?? 0,
            spent: Math.max(0, w?.spent ?? 0),
            orders: w?.orders ?? 0,
            lastSeenAt: s ? new Date(s.at).toISOString() : null,
          },
        ];
      }),
    ),
  };
}

class Dry extends Error {
  constructor(readonly split: Split) {
    super("dry");
  }
}

// B278 to B281: how visits, emails and accounts became people, and a person's say in it.
export function peopleRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  w.get("/matching", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const out = await c.get("ws")(async (tx) => {
      const [n, pairs, apart] = [
        await tx.execute<{
          known: number;
          visitors: number;
          emails: number;
          phones: number;
          accounts: number;
          browsers: number;
          several: number;
        }>(sql`
          with p as (select profile_id, count(*) filter (where type = 'email')::int as emails, count(*) filter (where type = 'phone')::int as phones, count(*) filter (where type not in ('email', 'phone', 'anonymous_id'))::int as accounts, count(*) filter (where type = 'anonymous_id')::int as browsers
            from identifiers where workspace_id = ${ws} group by 1)
          select count(*) filter (where emails + phones + accounts > 0)::int as known, count(*) filter (where emails + phones + accounts = 0)::int as visitors,
            coalesce(sum(emails), 0)::int as emails, coalesce(sum(phones), 0)::int as phones, coalesce(sum(accounts), 0)::int as accounts,
            coalesce(sum(browsers) filter (where emails + phones + accounts > 0), 0)::int as browsers, count(*) filter (where emails + phones + accounts > 0 and browsers > 1)::int as several from p`),
        await alike(tx, ws),
        await tx.execute<{ n: number }>(sql`select count(*)::int as n from kept_apart where workspace_id = ${ws}`),
      ];
      const shown = pairs.slice(0, SHOWN);
      const { currency, people } = await cards(tx, ws, [...new Set(shown.flatMap((p) => [p.a, p.b]))]);
      return {
        ...n.rows[0]!,
        apart: apart.rows[0]!.n,
        currency,
        more: pairs.length - shown.length,
        alike: shown.map((p) => ({ why: p.why, a: people.get(p.a)!, b: people.get(p.b)! })),
      };
    });
    return c.json(answer<Matching>(out));
  });

  // Two people side by side, before joining them.
  w.get("/matching/pair", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const q = pair.safeParse(c.req.query());
    if (!q.success) throw new ApiError(400, "give two profiles, as ?a= and ?b=");
    const { currency, people } = await c.get("ws")((tx) => cards(tx, ws, [q.data.a, q.data.b]));
    return c.json(answer<MatchPair>({ currency, a: people.get(q.data.a), b: people.get(q.data.b) }));
  });

  w.post("/matching/join", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const { a, b } = await body(c.req.raw, pair);
    const done = await c.get("ws")(async (tx) => {
      const r = await joinPeople(
        { tx, ws: m.workspaceId, config: (await published(tx, m.workspaceId)).config, now: deps.now() },
        a,
        b,
      );
      if (r) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "people.join", r.id);
      return r;
    });
    if (!done) throw new ApiError(409, "They are one person already, or one of them is gone");
    return c.json(done);
  });

  w.post("/matching/apart", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const { a, b } = await body(c.req.raw, pair);
    const ok = await c.get("ws")(async (tx) => {
      const r = await keepApart(
        {
          tx,
          ws: m.workspaceId,
          config: (await published(tx, m.workspaceId)).config,
          now: deps.now(),
          actor: c.get("actor").userId,
        },
        a,
        b,
      );
      if (r) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "people.apart", a);
      return r;
    });
    if (!ok) throw new ApiError(409, "They are one person already, or one of them is gone");
    return c.body(null, 204);
  });

  // dry: what would move, with nothing changed.
  w.post("/profiles/:id/split", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const id = uuid.safeParse(c.req.param("id"));
    if (!id.success) throw new ApiError(404, "no such profile");
    const b = await body(
      c.req.raw,
      z.strictObject({
        identifiers: z
          .array(z.strictObject({ type: z.string().regex(ID_TYPE), value: z.string().min(1).max(320) }))
          .min(1)
          .max(200),
        dry: z.boolean().default(false),
      }),
    );
    const done = await c
      .get("ws")(async (tx) => {
        const r = await splitPerson(
          {
            tx,
            ws: m.workspaceId,
            config: (await published(tx, m.workspaceId)).config,
            now: deps.now(),
            actor: c.get("actor").userId,
          },
          id.data,
          b.identifiers,
        );
        // Counted by doing it, then undone.
        if (r && b.dry) throw new Dry(r);
        if (r) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "people.split", r.id);
        return r;
      })
      .catch((e: unknown) => {
        if (e instanceof Dry) return e.split;
        throw e;
      });
    if (!done) throw new ApiError(422, "Pick some of what they are known as, and leave some");
    return c.json(b.dry ? { events: done.events, orders: done.orders } : done);
  });

  // B278: the event that first tied each of a person's identifiers to them, while it is kept.
  w.get("/profiles/:id/ties", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const id = uuid.safeParse(c.req.param("id"));
    if (!id.success) throw new ApiError(404, "no such profile");
    const rows = await c.get("ws")(async (tx) => {
      const ids = (
        await tx.execute<{
          type: string;
          value: string;
          at: string;
          event_id: string | null;
        }>(sql`select i.type, i.value, i.first_seen as at, i.event_id from identifiers i
        join profiles p on p.workspace_id = i.workspace_id and p.id = ${id.data} where i.workspace_id = ${ws} and i.profile_id = coalesce(p.merged_into, p.id) order by i.first_seen, i.type limit 200`)
      ).rows;
      const found = ids.some((i) => i.event_id)
        ? await tx
            .select({ eventId: events.eventId, type: events.type, name: events.name, source: sources.name })
            .from(events)
            .innerJoin(sources, eq(sources.id, events.sourceId))
            .where(
              and(
                eq(events.workspaceId, ws),
                inArray(
                  events.eventId,
                  ids.flatMap((i) => i.event_id ?? []),
                ),
              ),
            )
        : [];
      return ids.map((i) => ({
        type: i.type,
        value: i.value,
        at: new Date(i.at).toISOString(),
        by: found.find((e) => e.eventId === i.event_id) ?? null,
      }));
    });
    return c.json(answer<{ ties: Tie[] }>({ ties: rows }));
  });
  return w;
}
