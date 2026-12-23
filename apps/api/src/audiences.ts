import type { AudienceMembers, AudienceStatus, TraitQueryRun } from "@olanva/api-types";
import { audienceSize } from "@olanva/people";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audienceRule, configSchema, type AudienceRule } from "@olanva/config";
import { audienceMembers, audienceState, audienceSyncs, drafts, traitQueryState } from "@olanva/db";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { reportingCurrency } from "@olanva/insights";
import { published } from "./drafts.js";
import { labels } from "./profiles.js";

// The longest window a rule names, anywhere in it.
function longest(rule: AudienceRule): number {
  if ("all" in rule) return Math.max(0, ...rule.all.map(longest));
  if ("any" in rule) return Math.max(0, ...rule.any.map(longest));
  if ("not" in rule) return longest(rule.not);
  return "event" in rule ? rule.days : 0;
}

export function audienceRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const lookback = deps.rollupDays ?? 90;

  // B114: what a rule holds now, before it is saved. Another audience it names is read from the draft.
  w.post("/audiences/size", async (c) => {
    const { rule } = await body(c.req.raw, z.object({ rule: audienceRule }));
    // B117: refused with the limit named.
    if (longest(rule) > lookback)
      throw new ApiError(400, `a window is at most ${lookback} days, the lookback events are kept for`);
    const ws = c.get("member").workspaceId;
    return c.json(
      await c.get("ws")(async (tx) => {
        const [d] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws));
        const config = d ? configSchema.parse(d.body) : (await published(tx, ws)).config;
        return audienceSize(tx, rule, {
          ws,
          now: deps.now(),
          audiences: config.audiences,
          currency: (await reportingCurrency(tx, ws)).currency,
        });
      }),
    );
  });

  // B115: each published audience, its members now, and what each vendor last reported.
  w.get("/audiences", async (c) => {
    const ws = c.get("member").workspaceId;
    return c.json(
      answer<{ audiences: AudienceStatus[] }>(
        await c.get("ws")(async (tx) => {
          const { config } = await published(tx, ws);
          const states = new Map(
            (await tx.select().from(audienceState).where(eq(audienceState.workspaceId, ws))).map((s) => [
              s.audience,
              s,
            ]),
          );
          const syncs = await tx.select().from(audienceSyncs).where(eq(audienceSyncs.workspaceId, ws));
          return {
            audiences: Object.entries(config.audiences).map(([key, a]) => {
              const s = states.get(key);
              return {
                key,
                name: a.name,
                size: s?.evaluatedAt ? s.size : null,
                evaluatedAt: s?.evaluatedAt?.toISOString() ?? null,
                lastError: s?.lastError ?? null,
                destinations: a.destinations.map((d) => {
                  const y = syncs.find((x) => x.audience === key && x.destination === d);
                  return {
                    destination: d,
                    lastSyncAt: y?.lastSyncAt?.toISOString() ?? null,
                    vendor: y?.vendorStatus ?? null,
                    lastError: y?.lastError ?? null,
                    lastErrorAt: y?.lastErrorAt?.toISOString() ?? null,
                  };
                }),
              };
            }),
          };
        }),
      ),
    );
  });

  const PAGE = 50;

  // B222: who is in an audience now, the newest joiners first, each with what to call them.
  w.get("/audiences/:key/members", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const key = c.req.param("key");
    return c.json(
      answer<AudienceMembers>(
        await c.get("ws")(async (tx) => {
          const current = and(
            eq(audienceMembers.workspaceId, ws),
            eq(audienceMembers.audience, key),
            isNull(audienceMembers.leftAt),
          );
          // B225: a page at a time. Everyone in a first count joins at once, so the id breaks ties.
          // The time goes round trip as Postgres text, as JavaScript would drop its microseconds.
          const [at, id] = (c.req.query("before") ?? "").split("|");
          const after =
            at && id && /^\d{4}-\d\d-\d\d[ T][\d:.]+([+-]\d\d(:?\d\d)?|Z)?$/.test(at) && z.uuid().safeParse(id).success
              ? sql`(${audienceMembers.joinedAt}, ${audienceMembers.profileId}) < (${at}::timestamptz, ${id}::uuid)`
              : undefined;
          const [rows, [total]] = await Promise.all([
            tx
              .select({
                id: audienceMembers.profileId,
                joinedAt: audienceMembers.joinedAt,
                at: sql<string>`${audienceMembers.joinedAt}::text`,
              })
              .from(audienceMembers)
              .where(and(current, after))
              .orderBy(desc(audienceMembers.joinedAt), desc(audienceMembers.profileId))
              .limit(PAGE),
            tx
              .select({ n: sql<number>`count(*)::int` })
              .from(audienceMembers)
              .where(current),
          ]);
          const named = await labels(
            tx,
            ws,
            rows.map((r) => r.id),
          );
          const last = rows.at(-1);
          return {
            total: total?.n ?? 0,
            members: rows.map((r, i) => ({ ...named[i]!, joinedAt: r.joinedAt.toISOString() })),
            next: rows.length === PAGE && last ? `${last.at}|${last.id}` : null,
          };
        }),
      ),
    );
  });

  // B113: each trait query's last run.
  w.get("/trait-queries", async (c) => {
    const ws = c.get("member").workspaceId;
    const rows = await c.get("ws")((tx) =>
      tx.select().from(traitQueryState).where(eq(traitQueryState.workspaceId, ws)),
    );
    return c.json(
      answer<{ queries: TraitQueryRun[] }>({
        queries: rows.map((r) => ({
          key: r.query,
          lastRunAt: r.lastRunAt?.toISOString() ?? null,
          rows: r.rows,
          matched: r.matched,
          lastError: r.lastError,
        })),
      }),
    );
  });
  return w;
}
