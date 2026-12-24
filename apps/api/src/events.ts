import type { EventDetail, EventRow, KnownEvent, KnownTrait } from "@olanva/api-types";
import { type Unrouted, configSchema, route } from "@olanva/config";
import { deliveries, drafts, events, sources } from "@olanva/db";
import { cameBy, sitesOf } from "@olanva/insights";
import { STANDARD_EVENTS, commerce } from "@olanva/spec";
import { and, asc, desc, eq, lt, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { stillIn } from "./actor.js";
import { type ApiDeps, ApiError, type Env, answer } from "./context.js";
import { published, versionConfig } from "./published.js";
import { labels } from "./profiles.js";
import { SKIP_WORDS, statusLabel } from "./status-words.js";

// B234: why a destination took no copy of an event.
const UNROUTED_WORDS: Record<Unrouted | "later", string> = {
  off: "It was turned off.",
  "not listed": "This event isn't one it sends.",
  elsewhere: "It takes events from other sites or sources only.",
  renewal: "A subscription's next payment. Ad tools get the first one only, as that is the one an ad can bring.",
  warehouse: "It loads events in batches, only those its purposes allow.",
  audiences: "It syncs audiences, not events.",
  later: "It was published after this event arrived.",
};

// What came in: the events, their names, the people traits they carry, and the live tail.
export function eventRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  // Recent events, newest first, a page at a time (B225). q finds a person (visitor or user id), an event
  // name, an event id, or an order id. name, type, source and profile narrow it, and before continues from a page's next.
  w.get("/events", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    const limit = Math.max(1, Math.min(Math.floor(Number(q["limit"] ?? 50)) || 50, 500));
    const before = Number(q["before"]);
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          id: events.id,
          eventId: events.eventId,
          source: sources.name,
          receivedAt: events.receivedAt,
          type: events.type,
          name: events.name,
          anonymousId: events.anonymousId,
          userId: events.userId,
          context: sql<
            Parameters<typeof cameBy>[0] | null
          >`case when ${events.type} = 'page' then jsonb_build_object('campaign', ${events.body}->'context'->'campaign', 'page', ${events.body}->'context'->'page') end`,
          properties: sql<Record<
            string,
            unknown
          > | null>`case when ${events.type} in ('page', 'track') then ${events.body}->'properties' end`,
          profile: sql<
            string | null
          >`(select coalesce(p.merged_into, p.id) from profiles p where p.id = ${events.profileId} and p.workspace_id = ${ws})`,
        })
        .from(events)
        .innerJoin(sources, eq(sources.id, events.sourceId))
        .where(
          and(
            eq(events.workspaceId, ws),
            q["anonymousId"] ? eq(events.anonymousId, q["anonymousId"]) : undefined,
            q["userId"] ? eq(events.userId, q["userId"]) : undefined,
            q["name"] ? eq(events.name, q["name"]) : undefined,
            q["type"] ? eq(events.type, q["type"]) : undefined,
            q["source"] ? eq(sources.name, q["source"]) : undefined,
            // A person, with every profile merged into them (B214).
            q["profile"] && z.uuid().safeParse(q["profile"]).success
              ? sql`${events.profileId} in (select id from profiles where workspace_id = ${ws} and (id = ${q["profile"]} or merged_into = ${q["profile"]}))`
              : undefined,
            Number.isSafeInteger(before) && before > 0 ? lt(events.id, before) : undefined,
            q["q"]
              ? or(
                  eq(events.anonymousId, q["q"]),
                  eq(events.userId, q["q"]),
                  eq(events.name, q["q"]),
                  eq(events.eventId, q["q"]),
                  eq(events.orderId, q["q"]),
                )
              : undefined,
          ),
        )
        .orderBy(desc(events.id))
        .limit(limit),
    );
    const next = rows.length === limit ? String(rows.at(-1)!.id) : null;
    // What to call each person, and what each event was about, so a row reads without opening it.
    const ids = [...new Set(rows.map((r) => r.profile).filter((x): x is string => !!x))];
    const own = await c.get("ws")((tx) => sitesOf(tx, ws));
    const named = new Map((await c.get("ws")((tx) => labels(tx, ws, ids))).map((p) => [p.id, p.name ?? p.email]));
    return c.json(
      answer<{ events: EventRow[]; next: string | null }>({
        events: rows.map(({ id: _, properties, profile, context, ...e }) => {
          const about = commerce(properties ?? {});
          const came = context
            ? cameBy(
                {
                  ...(context.campaign && { campaign: context.campaign }),
                  ...(context.page && { page: context.page }),
                },
                own,
              )
            : null;
          const page = e.type === "page" ? (properties?.["title"] ?? properties?.["path"]) : null;
          return {
            ...e,
            person: (profile && named.get(profile)) || null,
            page: typeof page === "string" && page ? page : null,
            // What the visit came by, when it says more than nothing.
            came: came && came.channel !== "Direct" ? { channel: came.channel, campaign: came.campaign } : null,
            products: about.products.slice(0, 5).map((x) => ({ id: x.id, name: x.name ?? null })),
            value: e.type === "track" ? (about.value ?? null) : null,
            currency: about.currency ?? null,
          };
        }),
        next,
      }),
    );
  });

  // B226: the custom events a marketer picks from. What arrived in the last 30 days, with how often,
  // and what the draft's plan and codeless rules name, even before any arrived.
  w.get("/event-names", async (c) => {
    const ws = c.get("member").workspaceId;
    const since = new Date(deps.now().getTime() - 30 * 86_400_000).toISOString();
    const out = await c.get("ws")(async (tx) => {
      const seen = await tx.execute<{ name: string; n: number; at: string; from: string[] }>(
        sql`select e.name, count(*)::int as n, max(e.received_at) as at, array_agg(distinct s.name) as from from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.type = 'track' and e.name is not null and e.received_at > ${since} group by e.name order by n desc limit 500`,
      );
      const [d] = await tx.select({ body: drafts.body }).from(drafts).where(eq(drafts.workspaceId, ws));
      const config = d ? configSchema.parse(d.body) : (await published(tx, ws)).config;
      const planned = new Set(Object.keys(config.plan).filter((k) => k !== "*"));
      const codeless = new Set(Object.values(config.rules).map((r) => r.event));
      const names = new Map(
        seen.rows.map((r) => [
          r.name,
          { name: r.name, count: r.n, lastSeenAt: new Date(r.at).toISOString(), sources: r.from },
        ]),
      );
      // The standard names come last, so a new workspace still has the common events to pick.
      for (const n of [...planned, ...codeless, ...STANDARD_EVENTS])
        if (!names.has(n)) names.set(n, { name: n, count: 0, lastSeenAt: null as unknown as string, sources: [] });
      return [...names.values()].map((e) => ({
        ...e,
        planned: planned.has(e.name),
        codeless: codeless.has(e.name),
        standard: (STANDARD_EVENTS as readonly string[]).includes(e.name),
      }));
    });
    return c.json(answer<{ events: KnownEvent[] }>({ events: out }));
  });

  // B226: what is known about people, to pick from. Values only where there are few, such as a
  // plan or a yes or no, so nobody's own details are listed.
  w.get("/trait-names", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx.execute<{ name: string; people: number; values: string[] | null }>(sql`
        select name, count(*)::int as people, case when count(distinct value) <= 12 and count(*) > count(distinct value) then array_agg(distinct value#>>'{}' order by value#>>'{}') end as values
        from traits where workspace_id = ${c.get("member").workspaceId} and jsonb_typeof(value) in ('string', 'number', 'boolean') group by name order by people desc, name limit 300`),
    );
    return c.json(answer<{ traits: KnownTrait[] }>({ traits: rows.rows }));
  });

  // B34: one event, each copy received, and each destination's delivery with payload and answer.
  w.get("/events/:eventId", async (c) => {
    const ws = c.get("member").workspaceId;
    const id = c.req.param("eventId");
    const [copies, rows] = await c.get("ws")(
      async (tx) =>
        [
          await tx
            .select({
              source: sources.name,
              type: sources.type,
              receivedAt: events.receivedAt,
              configVersion: events.configVersion,
              profileId: events.profileId,
              body: events.body,
            })
            .from(events)
            .innerJoin(sources, eq(sources.id, events.sourceId))
            .where(and(eq(events.workspaceId, ws), eq(events.eventId, id)))
            .orderBy(asc(events.id)),
          await tx
            .select()
            .from(deliveries)
            .where(and(eq(deliveries.workspaceId, ws), eq(deliveries.eventId, id)))
            .orderBy(asc(deliveries.id)),
        ] as const,
    );
    if (copies.length === 0) throw new ApiError(404, "no event with that id in the last retention window");
    // The first copy is the one routed, by the version live when it arrived.
    const first = copies[0]!;
    const routedBody = first.body as Record<string, unknown>;
    const [{ config }, routedBy] = await c.get("ws")(async (tx) => [
      await published(tx, ws),
      first.configVersion == null ? undefined : await versionConfig(tx, ws, first.configVersion),
    ]);
    const taken = new Set(rows.map((d) => d.destination));
    const notSent: { destination: string; module: string; why: Unrouted | "later"; reason: string }[] = [];
    // A consent record only updates the person, so no destination is meant to take it.
    const routes = routedBody["type"] === "consent" ? {} : (routedBy?.destinations ?? {});
    for (const [name, d] of Object.entries(routes)) {
      const r = route(d, deps.catalogue[d.module], routedBody, { name: first.source, type: first.type });
      if (!taken.has(name) && "skip" in r)
        notSent.push({ destination: name, module: d.module, why: r.skip, reason: UNROUTED_WORDS[r.skip] });
    }
    if (routedBody["type"] !== "consent")
      for (const [name, d] of Object.entries(config.destinations))
        if (!taken.has(name) && !routedBy?.destinations[name])
          notSent.push({ destination: name, module: d.module, why: "later", reason: UNROUTED_WORDS.later });
    return c.json(
      answer<EventDetail>({
        eventId: id,
        copies: copies.map(({ type: _, ...x }) => x),
        notSent,
        deliveries: rows.map((d) => ({
          destination: d.destination,
          path: d.path,
          status: d.status,
          label: statusLabel(deps.catalogue[config.destinations[d.destination]?.module ?? ""], d.status),
          skipReason: d.skipReason ? (SKIP_WORDS[d.skipReason] ?? d.skipReason) : null,
          attempts: d.attempts,
          nextAt: d.nextAt,
          fallback: d.fallback,
          configVersion: d.configVersion,
          payload: d.payload,
          response: d.response,
          // B132: the vendor's message, the field it names and the module's fix.
          error: d.lastError,
          updatedAt: d.updatedAt,
        })),
      }),
    );
  });

  // The live event tail, as `olanva tail` shows it (B12), for this workspace only.
  w.get("/tail", (c) => {
    const ws = c.get("member").workspaceId;
    const f = c.req.query();
    return streamSSE(c, async (stream) => {
      const queue: string[] = [];
      let wake: (() => void) | undefined;
      const stop = await deps.tail.subscribe(ws, (e) => {
        if (f["source"] && e.src !== f["source"]) return;
        if (f["event"] && e.event !== f["event"]) return;
        if (f["id"] && e.anonymousId !== f["id"] && e.userId !== f["id"]) return;
        queue.push(JSON.stringify(e));
        wake?.();
      });
      stream.onAbort(stop);
      await stream.writeSSE({ event: "ready", data: "{}" });
      // Asked again as it goes on, as someone taken out of the workspace may still have it open (B299).
      let asked = performance.now();
      while (!stream.aborted) {
        if (performance.now() - asked >= (deps.recheckMs ?? 10_000)) {
          if (!(await stillIn(deps, c.req.raw.headers, ws))) break;
          asked = performance.now();
        }
        while (queue.length) await stream.writeSSE({ event: "event", data: queue.shift()! });
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, deps.recheckMs ?? 10_000);
        });
        if (!queue.length) await stream.writeSSE({ event: "ping", data: "{}" });
      }
      stop();
    });
  });

  return w;
}
