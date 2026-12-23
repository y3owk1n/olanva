import type {
  EventDetail,
  EventRow,
  Health,
  KnownEvent,
  KnownTrait,
  Reach,
  Replay,
  ViolationRule,
} from "@olanva/api-types";
import { and, asc, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  cspReports,
  deliveries,
  drafts,
  events,
  replays,
  sources,
  violations,
  warehouseState,
  workspaces,
  type Tx,
} from "@olanva/db";
import { configSchema, route, type Config, type Unrouted } from "@olanva/config";
import { commerce, STANDARD_EVENTS } from "@olanva/spec";
import type { DestinationModule } from "@olanva/plugin-kit";
import { cameBy, roomy, sitesOf } from "@olanva/insights";
import { stillIn } from "./actor.js";
import { audit } from "./audit.js";
import { published, versionConfig } from "./drafts.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { body } from "./body.js";
import { timeZone } from "./insights.js";
import { labels } from "./profiles.js";

const SKIP_WORDS: Record<string, string> = {
  duplicate: "another copy of this event was delivered",
  "no browser for a server event": "sent from a server, so there was no page to run the tag on",
  "nothing to send for this event": "the destination has nothing to send for this event",
  filter: "the event lacks what the destination needs, such as its vendor cookies",
  condition: "the event did not meet the destination's condition for it",
  "own account": "it came from this app account, so it is not sent back",
  "plugin removed": "its plugin was removed",
};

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

// B129: the words a status is shown in, such as "accepted by PostHog" or "tag fired".
function statusLabel(module: DestinationModule<any> | undefined, status: string): string {
  return status === "sent" ? (module?.sentLabel ?? "sent") : status === "fired" ? "tag fired" : status;
}

export function observe(deps: ApiDeps) {
  const w = new Hono<Env>();

  // Recent events, newest first, a page at a time (B225). q finds a person (visitor or user id), an event
  // name, an event id, or an order id. name, type, source and profile narrow it, and before continues from a page's next.
  w.get("/events", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    const limit = Math.min(Number(q["limit"] ?? 50) || 50, 500);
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

  // B263: for each event that came in, how many reached each destination and what became of the
  // rest. An event counts once however many copies or paths it had, by the best that happened.
  w.get("/reach", async (c) => {
    const ws = c.get("member").workspaceId;
    const days = Number(z.enum(["1", "7", "30"]).catch("7").parse(c.req.query("days")));
    const since = new Date(deps.now().getTime() - days * 86_400_000).toISOString();
    // Not what Olanva made itself, such as an audience entry.
    const mine = sql`e.type in ('track', 'page') and e.body->'context'->'library'->>'name' is distinct from 'olanva'`;
    const [came, went, failed, batches] = await c.get("ws")(async (tx) => {
      await roomy(tx);
      // What came in, once and narrow, as the counts below each need it. An id is a number here, which
      // takes far less room to tell apart.
      await tx.execute(sql`create temp table ol_came on commit drop as
        select e.id as row, coalesce(e.name, e.type) as event, hashtextextended(e.event_id, 0) as id, e.received_at as at from events e where e.workspace_id = ${ws} and e.received_at >= ${since}::timestamptz and ${mine}`);
      await tx.execute(sql`analyze ol_came`);
      return [
        await tx.execute<{ event: string; n: number; at: string }>(
          sql`select event, count(*)::int as n, max(at) as at from (select event, id, max(at) as at from ol_came group by 1, 2) x group by 1 order by 2 desc limit 200`,
        ),
        await tx.execute<{
          event: string;
          destination: string;
          state: "sent" | "failed" | "waiting" | "unsure" | "held";
          why: string | null;
          n: number;
          at: string;
        }>(sql`
          select event, destination, state, case when state = 'held' then why end as why, count(*)::int as n, max(at) as at from (
            select e.event, d.destination, max(d.updated_at) as at,
              case when bool_or(d.status in ('sent', 'fired')) then 'sent' when bool_or(d.status in ('dead', 'failed')) then 'failed' when bool_or(d.status in ('pending', 'retrying')) then 'waiting' when bool_or(d.status = 'unconfirmed') then 'unsure' else 'held' end as state,
              min(d.skip_reason) filter (where d.skip_reason <> 'duplicate') as why
            from ol_came e join deliveries d on d.event_row = e.row where d.workspace_id = ${ws} group by e.event, d.destination, e.id
          ) x group by 1, 2, 3, 4`),
        await tx.execute<{
          event: string;
          destination: string;
          id: string;
          error: { message?: string; fix?: string } | null;
          at: string;
        }>(sql`
          select distinct on (e.event, d.destination) e.event, d.destination, d.event_id as id, d.last_error as error, d.updated_at as at
          from deliveries d join ol_came e on e.row = d.event_row
          where d.workspace_id = ${ws} and d.status in ('dead', 'failed', 'retrying') order by 1, 2, d.updated_at desc`),
        await tx
          .select({
            destination: warehouseState.destination,
            through: warehouseState.scannedThrough,
            error: warehouseState.lastError,
          })
          .from(warehouseState)
          .where(eq(warehouseState.workspaceId, ws)),
      ] as const;
    });
    type Cell = {
      event: string;
      destination: string;
      sent: number;
      failed: number;
      waiting: number;
      unsure: number;
      held: { purposes: string[] | null; why: string; n: number }[];
      problem: { eventId: string; message: string | null; fix: string | null; at: string } | null;
    };
    const cells = new Map<string, Cell>();
    const cell = (event: string, destination: string) => {
      const k = JSON.stringify([event, destination]);
      return (
        cells.get(k) ??
        cells.set(k, { event, destination, sent: 0, failed: 0, waiting: 0, unsure: 0, held: [], problem: null }).get(k)!
      );
    };
    for (const r of went.rows) {
      const x = cell(r.event, r.destination);
      if (r.state !== "held") x[r.state] += r.n;
      else {
        const asked = /^consent not granted for (.+)$/.exec(r.why ?? "")?.[1];
        x.held.push({
          purposes: asked ? asked.split(", ") : null,
          why: SKIP_WORDS[r.why ?? ""] ?? r.why ?? "another copy of this event was delivered",
          n: r.n,
        });
      }
    }
    for (const r of failed.rows)
      cell(r.event, r.destination).problem = {
        eventId: r.id,
        message: r.error?.message ?? null,
        fix: r.error?.fix ?? null,
        at: new Date(r.at).toISOString(),
      };
    return c.json(
      answer<Reach>({
        days,
        events: came.rows.map((r) => ({ name: r.event, count: r.n, lastSeenAt: new Date(r.at).toISOString() })),
        cells: [...cells.values()],
        batches,
      }),
    );
  });

  // B129: delivery counts per destination and path for 24 hours and 7 days.
  w.get("/health", async (c) => {
    const ws = c.get("member").workspaceId;
    const now = deps.now();
    const { config } = await c.get("ws")((tx) => published(tx, ws));
    const windows = { "24h": 86_400_000, "7d": 7 * 86_400_000 };
    const out = {} as Health["windows"];
    for (const [label, ms] of Object.entries(windows)) {
      const rows = await c.get("ws")((tx) =>
        tx
          .select({
            destination: deliveries.destination,
            path: deliveries.path,
            status: deliveries.status,
            skipReason: deliveries.skipReason,
            n: sql<number>`count(*)::int`,
          })
          .from(deliveries)
          .where(and(eq(deliveries.workspaceId, ws), gte(deliveries.createdAt, new Date(now.getTime() - ms))))
          .groupBy(deliveries.destination, deliveries.path, deliveries.status, deliveries.skipReason),
      );
      const byDest: Health["windows"]["7d"] = {};
      for (const r of rows) {
        const module = deps.catalogue[config.destinations[r.destination]?.module ?? ""];
        const d = (byDest[r.destination] ??= { title: module?.title ?? r.destination, paths: {} });
        const p = (d.paths[r.path] ??= { total: 0, statuses: {}, skipped: {} });
        p.total += r.n;
        const shown = statusLabel(module, r.status);
        p.statuses[shown] = (p.statuses[shown] ?? 0) + r.n;
        if (r.status === "skipped") {
          const why = SKIP_WORDS[r.skipReason ?? ""] ?? r.skipReason ?? "skipped";
          p.skipped[why] = (p.skipped[why] ?? 0) + r.n;
        }
      }
      out[label as keyof typeof out] = byDest;
    }
    // B134: events with a page's own id, as before consent, apart from the rest and not counted as visitors.
    const traffic = {} as Health["traffic"];
    for (const [label, ms] of Object.entries(windows)) {
      const [t] = await c.get("ws")((tx) =>
        tx
          .select({
            events: sql<number>`count(*)::int`,
            beforeConsent: sql<number>`(count(*) filter (where ${events.ephemeral}))::int`,
            visitors: sql<number>`(count(distinct ${events.anonymousId}) filter (where not ${events.ephemeral}))::int`,
          })
          .from(events)
          .where(and(eq(events.workspaceId, ws), gte(events.receivedAt, new Date(now.getTime() - ms)))),
      );
      traffic[label as keyof typeof traffic] = t!;
    }
    // The week by day where the reader is, for each destination, today last.
    const tz = timeZone(c.req.query("tz") ?? "UTC");
    const daily = await c.get("ws")((tx) =>
      tx.execute<{ destination: string; day: string; status: string; n: number }>(sql`
        select destination, to_char(created_at at time zone ${tz}, 'YYYY-MM-DD') as day, status, count(*)::int as n from deliveries
        where workspace_id = ${ws} and created_at >= ${new Date(now.getTime() - windows["7d"]).toISOString()}::timestamptz group by 1, 2, 3`),
    );
    const names = Array.from({ length: 7 }, (_, i) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(now.getTime() - (6 - i) * 86_400_000)),
    );
    const days: Record<string, { day: string; sent: number; failed: number; skipped: number; waiting: number }[]> = {};
    for (const r of daily.rows) {
      const d = (days[r.destination] ??= names.map((day) => ({
        day,
        sent: 0,
        failed: 0,
        skipped: 0,
        waiting: 0,
      }))).find((x) => x.day === r.day);
      if (d)
        d[
          r.status === "sent" || r.status === "fired"
            ? "sent"
            : r.status === "dead" || r.status === "failed"
              ? "failed"
              : r.status === "skipped"
                ? "skipped"
                : "waiting"
        ] += r.n;
    }
    const match = await c.get("ws")((tx) => matchCoverage(deps, tx, ws, config, now));
    // B133: hosts the site's CSP blocked in the last 7 days, to add to that directive.
    const csp = await c.get("ws")((tx) =>
      tx
        .select({
          destination: cspReports.destination,
          host: cspReports.host,
          directive: cspReports.directive,
          count: cspReports.count,
          lastSeenAt: cspReports.lastSeenAt,
        })
        .from(cspReports)
        .where(and(eq(cspReports.workspaceId, ws), gte(cspReports.lastSeenAt, new Date(now.getTime() - WEEK))))
        .orderBy(asc(cspReports.destination), asc(cspReports.host)),
    );
    const rules = await c.get("ws")((tx) => ruleFires(tx, ws, config, now));
    return c.json(answer<Health>({ at: now, windows: out, days, traffic, match, csp, rules }));
  });

  // B63: plan violations by rule over the last 7 days, a count per day and the latest payload.
  w.get("/violations", async (c) => {
    const since = new Date(deps.now().getTime() - WEEK + 86_400_000).toISOString().slice(0, 10);
    const ws = c.get("member").workspaceId;
    const [all, plan] = await c.get("ws")(async (tx) => [
      await tx
        .select()
        .from(violations)
        .where(and(eq(violations.workspaceId, ws), gte(violations.day, since)))
        .orderBy(asc(violations.event), asc(violations.rule), asc(violations.day)),
      (await published(tx, ws)).config.plan,
    ]);
    // One the published plan has settled since is no longer a problem.
    const rows = all.filter((r) =>
      r.rule === "unplanned"
        ? !(r.event in plan) && (plan["*"]?.unplanned ?? "allow") !== "allow"
        : plan[r.event]?.properties,
    );
    const rules = new Map<
      string,
      {
        event: string;
        rule: string;
        action: ViolationRule["action"];
        message: string;
        sample: unknown;
        lastSeenAt: Date;
        total: number;
        days: { day: string; count: number }[];
      }
    >();
    for (const r of rows) {
      const key = `${r.event}\n${r.rule}`;
      const g = rules.get(key) ?? {
        event: r.event,
        rule: r.rule,
        action: r.action,
        message: r.message,
        sample: r.sample,
        lastSeenAt: r.lastSeenAt,
        total: 0,
        days: [],
      };
      if (r.lastSeenAt >= g.lastSeenAt)
        Object.assign(g, { action: r.action, message: r.message, sample: r.sample, lastSeenAt: r.lastSeenAt });
      g.total += r.count;
      g.days.push({ day: r.day, count: r.count });
      rules.set(key, g);
    }
    return c.json(
      answer<{ since: string; rules: ViolationRule[] }>({
        since,
        rules: [...rules.values()].sort((a, b) => b.total - a.total),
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

  // B36: queued here, run by the worker, which reads the raw log.
  w.post("/replays", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z
        .object({
          destinations: z.array(z.string()).min(1),
          mode: z.enum(["dead", "range"]),
          from: z.iso.datetime({ offset: true }).optional(),
          to: z.iso.datetime({ offset: true }).optional(),
          force: z.boolean().default(false),
        })
        .refine((r) => r.mode === "dead" || (r.from && r.to && r.from < r.to), {
          message: "a range replay needs from before to",
        }),
    );
    const now = deps.now();
    const [r] = await c.get("ws")(async (tx) => {
      const { config } = await published(tx, m.workspaceId);
      for (const d of b.destinations)
        if (!config.destinations[d]) throw new ApiError(400, `no published destination named ${d}`);
      const row = await tx
        .insert(replays)
        .values({
          workspaceId: m.workspaceId,
          requestedBy: c.get("actor").email,
          destinations: b.destinations,
          mode: b.mode,
          from: b.from ? new Date(b.from) : null,
          to: b.to ? new Date(b.to) : null,
          force: b.force,
          createdAt: now,
        })
        .returning();
      await audit(tx, m.workspaceId, c.get("actor"), now, "replay", b.destinations.join(", "), b);
      return row;
    });
    return c.json({ replay: r }, 202);
  });
  w.get("/replays", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select()
        .from(replays)
        .where(eq(replays.workspaceId, c.get("member").workspaceId))
        .orderBy(desc(replays.id))
        .limit(50),
    );
    return c.json(answer<{ replays: Replay[] }>({ replays: rows }));
  });
  w.get("/replays/:id", async (c) => {
    const [r] = await c.get("ws")((tx) =>
      tx
        .select()
        .from(replays)
        .where(and(eq(replays.workspaceId, c.get("member").workspaceId), eq(replays.id, Number(c.req.param("id"))))),
    );
    if (!r) throw new ApiError(404, "no such replay");
    return c.json({ replay: r });
  });

  return w;
}

const WEEK = 7 * 86_400_000;
const DAY = 86_400_000;

// B164: how often each published codeless rule fired per day (UTC), the last 8 days and today.
// A rule that fired on 7 days running and then not on a whole day is silent until it fires again.
// History goes back 30 days, so a rule silent for longer drops the warning.
async function ruleFires(tx: Tx, ws: string, config: Config, now: Date) {
  const today = Math.floor(now.getTime() / DAY) * DAY;
  const day = (ago: number) => new Date(today - ago * DAY).toISOString().slice(0, 10);
  const named = [...new Set(Object.values(config.rules).map((r) => r.event))];
  if (!named.length) return [];
  const rows = await tx.execute<{ rule: string; day: string; n: number }>(
    sql`select body->'context'->>'rule' as rule, to_char(received_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*)::int as n
        from events where workspace_id = ${ws} and name in (${sql.join(
          named.map((n) => sql`${n}`),
          sql`, `,
        )}) and received_at >= ${new Date(today - 30 * DAY)} and body->'context'->>'rule' is not null group by 1, 2`,
  );
  const counts = new Map(rows.rows.map((r) => [`${r.rule}\n${r.day}`, r.n]));
  return Object.entries(config.rules).map(([id, r]) => {
    const n = (ago: number) => counts.get(`${id}\n${day(ago)}`) ?? 0;
    const days = Array.from({ length: 9 }, (_, i) => ({ day: day(8 - i), count: n(8 - i) }));
    // The last day it fired before today, then the 7 days ending there.
    let last = 1;
    while (last <= 30 && n(last) === 0) last++;
    const streak = Array.from({ length: 7 }, (_, i) => n(last + i)).every((c) => c > 0);
    const silent = r.enabled && n(0) === 0 && last > 1 && last + 6 <= 30 && streak;
    return { id, event: r.event, enabled: r.enabled, days, silent };
  });
}
type Shares = { conversions: number; clickId: number; email: number; cookie: number };

// B130: of each ad destination's delivered conversions in the last 7 days, the share that
// carried a click id, an email and the vendor's cookie, with a warning for each share that
// fell by half against the 7 days before.
async function matchCoverage(deps: ApiDeps, tx: Tx, ws: string, config: Config, now: Date) {
  const [w] = await tx.select({ kind: workspaces.kind }).from(workspaces).where(eq(workspaces.id, ws));
  const conversions = [
    ...new Set([
      ...(w?.kind === "leads" ? [] : ["Order Completed"]),
      ...(w?.kind === "shop" ? [] : ["Lead Created"]),
      ...Object.entries(config.plan)
        .filter(([, p]) => p.conversion)
        .map(([k]) => k),
    ]),
  ];
  const out: Record<string, { week: Shares; before: Shares; warnings: string[] }> = {};
  for (const [name, d] of Object.entries(config.destinations)) {
    const module = deps.catalogue[d.module];
    if (module?.category !== "ads") continue;
    const clickIds = module.match?.clickIds ?? [];
    const cookies = module.match?.cookies ?? [];
    const has = (path: string, keys: readonly string[]) =>
      keys.length
        ? sql`(${sql.join(
            keys.map((k) => sql`e.body->'context'->${path} ? ${k}`),
            sql` or `,
          )})`
        : sql`false`;
    const email = sql`coalesce(e.body->'traits'->>'email', e.body->'context'->'traits'->>'email', e.body->'properties'->>'email') is not null`;
    const shares = async (from: Date, to: Date): Promise<Shares> => {
      const r = await tx.execute<{ n: number; click: number; mail: number; cookie: number }>(sql`
        select count(*)::int as n,
          (count(*) filter (where ${has("clickIds", clickIds)}))::int as click,
          (count(*) filter (where ${email}))::int as mail,
          (count(*) filter (where ${has("cookies", cookies)}))::int as cookie
        from deliveries dl join events e on e.id = dl.event_row
        where dl.workspace_id = ${ws} and dl.destination = ${name} and dl.status in ('sent', 'fired')
          and dl.created_at >= ${from} and dl.created_at < ${to}
          and e.name in ${sql`(${sql.join(
            conversions.map((c) => sql`${c}`),
            sql`, `,
          )})`}`);
      const x = r.rows[0]!;
      const share = (k: number) => (x.n ? k / x.n : 0);
      return { conversions: x.n, clickId: share(x.click), email: share(x.mail), cookie: share(x.cookie) };
    };
    const week = await shares(new Date(now.getTime() - WEEK), now);
    const before = await shares(new Date(now.getTime() - 2 * WEEK), new Date(now.getTime() - WEEK));
    const words = {
      clickId: "carrying a click id",
      email: "carrying an email",
      cookie: "carrying the vendor cookie",
    } as const;
    const warnings = (Object.keys(words) as (keyof typeof words)[])
      .filter((k) => before.conversions > 0 && week.conversions > 0 && before[k] > 0 && week[k] <= before[k] / 2)
      .map(
        (k) =>
          `Conversions ${words[k]} fell from ${Math.round(before[k] * 100)}% to ${Math.round(week[k] * 100)}% against the week before.`,
      );
    out[name] = { week, before, warnings };
  }
  return out;
}
