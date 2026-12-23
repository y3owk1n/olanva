import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { connectors } from "@olanva/catalogue";
import { alertRules, alerts, audienceSyncs, connections, sources, warehouseState, type Tx } from "@olanva/db";
import { fromFile } from "@olanva/insights";
import type { ApiDeps, Env } from "./context.js";
import { published } from "./drafts.js";

const DAY = 86_400_000;
// Time enough to make a new key, and close enough to act on.
const WARN = 10 * DAY;

// B274: what someone has to do something about, worst first. Each is gone once it is put right.
export type Attention =
  | { kind: "alert"; message: string; at: Date }
  | { kind: "source"; id: string; name: string; title: string; costs: boolean; error: string }
  | { kind: "failed"; destination: string; title: string; events: number }
  | { kind: "warehouse"; destination: string; title: string; error: string }
  | { kind: "audience"; audience: string; title: string; error: string }
  | { kind: "site"; id: string; name: string; origin: string }
  | { kind: "costs"; platform: string; day: string }
  // Its key ends by itself on this day. Where to renew it: a source by its id, or a destination by its name.
  | { kind: "expiring"; title: string; day: string; days: number; source?: string; destination?: string };

// shop.example.com and www.example.com are example.com's. A country's own endings count as one word more.
const domainOf = (origin: string) => {
  const words = new URL(origin).hostname.split(".");
  return words
    .slice(/^(co|com|net|org|gov|edu|ac)$/.test(words.at(-2) ?? "") && words.at(-1)!.length === 2 ? -3 : -2)
    .join(".");
};

async function attention(tx: Tx, ws: string, deps: ApiDeps): Promise<Attention[]> {
  const now = deps.now().getTime();
  const { config } = await published(tx, ws);
  const title = (d: string) => deps.catalogue[config.destinations[d]?.module ?? ""]?.title ?? d;
  const open = await tx
    .select({
      message: alerts.message,
      at: alerts.openedAt,
      kind: alertRules.kind,
      destination: alertRules.destination,
      source: alertRules.source,
    })
    .from(alerts)
    .innerJoin(alertRules, eq(alertRules.id, alerts.ruleId))
    .where(and(eq(alerts.workspaceId, ws), isNull(alerts.closedAt)))
    .orderBy(desc(alerts.openedAt))
    .limit(10);
  const broken = (
    await tx.execute<{ id: string; name: string; module: string; error: string }>(
      sql`select s.id, s.name, s.module, st.last_error as error from source_state st join sources s on s.id = st.source_id where st.workspace_id = ${ws} and s.removed_at is null and s.paused_at is null and st.last_error is not null order by s.name`,
    )
  ).rows;
  // An event counts once a tool, however many of its copies failed. What was sent again and got there has.
  const failed = (
    await tx.execute<{ destination: string; n: number }>(
      sql`select destination, count(distinct event_id)::int as n from deliveries where workspace_id = ${ws} and status = 'dead' and updated_at > ${new Date(now - DAY).toISOString()}::timestamptz group by 1 order by 2 desc`,
    )
  ).rows;
  const syncs = await tx
    .select()
    .from(audienceSyncs)
    .where(and(eq(audienceSyncs.workspaceId, ws), isNotNull(audienceSyncs.lastError)));
  // Only an address that looks like theirs, as a key is public and anyone can put it on a site (B276).
  const away = (
    await tx.execute<{ id: string; name: string; origins: string[]; reason: string }>(
      sql`select s.id, s.name, s.origins, r.reason from source_rejections r join sources s on s.id = r.source_id where r.workspace_id = ${ws} and s.removed_at is null and s.type = 'browser' and r.reason like 'site %' and r.last_seen_at > ${new Date(now - DAY).toISOString()}::timestamptz order by r.last_seen_at desc`,
    )
  ).rows
    .map((r) => ({ kind: "site" as const, id: r.id, name: r.name, origin: r.reason.slice(5), known: r.origins }))
    .filter((r) => !r.known.includes(r.origin) && r.known.some((o) => domainOf(o) === domainOf(r.origin)))
    .map(({ known: _, ...r }) => r);
  const loads = await tx.select().from(warehouseState).where(eq(warehouseState.workspaceId, ws));
  const ended = (
    await tx.execute<{ platform: string; day: string }>(sql`
    select a.platform, max(a.day)::text as day from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and a.platform <> 'other' group by 1
    having bool_and(${fromFile}) and max(a.day) < ${new Date(now - 3 * DAY).toISOString().slice(0, 10)}::date and max(a.day) > ${new Date(now - 30 * DAY).toISOString().slice(0, 10)}::date order by 1`)
  ).rows;
  // B283: a key is as old as its connection, or older if it was made before it was saved.
  const saved = await tx
    .select({ name: connections.name, at: connections.updatedAt })
    .from(connections)
    .where(and(eq(connections.workspaceId, ws), isNull(connections.deletedAt)));
  const ends = (connection: string | null | undefined, days: number | undefined) => {
    const at = saved.find((x) => x.name === connection)?.at;
    if (!at || !days) return undefined;
    const end = at.getTime() + days * DAY;
    return end > now && end - now < WARN ? { day: new Date(end).toISOString().slice(0, 10), days } : undefined;
  };
  const apps = await tx
    .select({ id: sources.id, module: sources.module, connection: sources.connection })
    .from(sources)
    .where(and(eq(sources.workspaceId, ws), isNotNull(sources.connection)));
  const expiring: Attention[] = [
    ...apps.flatMap((s) => {
      const m = connectors[s.module ?? ""];
      const e = ends(s.connection, m?.secretDays);
      return m && e ? [{ kind: "expiring" as const, title: m.title, source: s.id, ...e }] : [];
    }),
    ...Object.entries(config.destinations).flatMap(([name, d]) => {
      const e = d.enabled ? ends(d.connection, deps.catalogue[d.module]?.secretDays) : undefined;
      return e ? [{ kind: "expiring" as const, title: title(name), destination: name, ...e }] : [];
    }),
  ];
  // An alert already says it.
  const told = (d: string) => open.some((a) => a.kind === "dead" && (a.destination === "*" || a.destination === d));
  const quiet = new Set(open.flatMap((a) => (a.kind === "silence" && a.source ? [a.source] : [])));
  return [
    ...open
      .filter((a) => !(a.kind === "silence" && broken.some((s) => s.name === a.source && quiet.has(s.name))))
      .map((a) => ({ kind: "alert" as const, message: a.message, at: a.at })),
    ...broken.map((s) => ({
      kind: "source" as const,
      id: s.id,
      name: s.name,
      title: connectors[s.module]?.title ?? s.name,
      costs: connectors[s.module]?.kind === "costs",
      error: s.error,
    })),
    ...failed
      .filter((f) => config.destinations[f.destination]?.enabled && !told(f.destination))
      .map((f) => ({ kind: "failed" as const, destination: f.destination, title: title(f.destination), events: f.n })),
    ...loads
      .filter((l) => l.lastError && config.destinations[l.destination]?.enabled)
      .map((l) => ({
        kind: "warehouse" as const,
        destination: l.destination,
        title: title(l.destination),
        error: l.lastError!,
      })),
    ...syncs
      .filter((s) => config.audiences[s.audience]?.destinations.includes(s.destination))
      .map((s) => ({
        kind: "audience" as const,
        audience: config.audiences[s.audience]!.name ?? s.audience,
        title: title(s.destination),
        error: s.lastError!,
      })),
    ...away,
    ...expiring,
    ...ended.map((e) => ({ kind: "costs" as const, ...e })),
  ];
}

export function attentionRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/attention", async (c) =>
    c.json({ items: await c.get("ws")((tx) => attention(tx, c.get("member").workspaceId, deps)) }),
  );
  return w;
}
