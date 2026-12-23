import type { Health, ViolationRule } from "@olanva/api-types";
import type { Config } from "@olanva/config";
import { type Tx, cspReports, deliveries, events, violations, workspaces } from "@olanva/db";
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { Hono } from "hono";
import { type ApiDeps, type Env, answer } from "./context.js";
import { published } from "./published.js";
import { timeZone } from "./insights.js";
import { SKIP_WORDS, statusLabel } from "./status-words.js";

const DAY = 86_400_000;
const WEEK = 7 * DAY;

// How delivery went: counts by destination, matching, blocked tags, silent rules and plan problems.
export function healthRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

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

  return w;
}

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
