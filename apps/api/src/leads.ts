import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { events, leadMarks, newWriteKey, profiles, sources, withdrawnEvents, type Tx } from "@olanva/db";
import { LEADS_SHOWN, leadsOf, MARKED, markEvent, PASSING, STATUSES } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";
import { model, windowFor } from "./insights.js";
import { CURRENCY } from "./money.js";
import { labels } from "./profiles.js";

// Long enough to notice a slip, and short enough that an ad tool still learns today.
export const WAIT_MS = 5 * 60_000;

// B339: the leads, and what someone here says of each.
export function leadRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const window = windowFor(deps);

  w.get("/leads", async (c) => {
    need(c.get("member"), "read");
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    const status = z.enum(STATUSES).optional().catch(undefined).parse(q["status"]);
    const skip = Math.max(0, Math.min(100_000, Math.floor(Number(q["skip"] ?? 0)) || 0));
    return c.json(
      await c.get("ws")(async (tx) => {
        const r = await leadsOf(tx, await window(tx, ws, { days: q["days"], from: q["from"], to: q["to"], tz: q["tz"], view: "leads" }), model(q), { status, skip });
        const ids = [...new Set(r.leads.flatMap((l) => (l.person && z.uuid().safeParse(l.person).success ? [l.person] : [])))];
        const named = new Map((await labels(tx, ws, ids)).map((p) => [p.id, p]));
        return { ...r, shown: LEADS_SHOWN, leads: r.leads.map((l) => ({ ...l, person: (l.person && named.get(l.person)) || null })) };
      }),
    );
  });

  w.post("/leads/:eventId", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const lead = c.req.param("eventId");
    const b = await body(
      c.req.raw,
      z
        .object({ status: z.enum(STATUSES), value: z.number().positive().max(1e12).nullable().default(null), currency: CURRENCY.nullable().default(null) })
        .refine((x) => x.value === null || x.currency !== null, "an amount needs its currency")
        .refine((x) => x.status === "won" || x.value === null, "only a lead that is won has an amount"),
    );
    const out = await c.get("ws")(async (tx) => {
      const mine = and(eq(leadMarks.workspaceId, m.workspaceId), eq(leadMarks.eventId, lead));
      const [e] = await tx.select({ profile: events.profileId, anon: events.anonymousId, passing: events.ephemeral }).from(events).where(and(eq(events.workspaceId, m.workspaceId), eq(events.eventId, lead), eq(events.name, "Lead Created"))).limit(1);
      if (!e) throw new ApiError(404, "no such lead");
      const [had] = await tx.select().from(leadMarks).where(mine).for("update");
      if (had && had.status === b.status && had.value === b.value && had.currency === b.currency) return had;
      const source = await markedSource(tx, m.workspaceId, deps.now());
      const told = b.status === "good" || b.status === "won" ? markEvent(m.workspaceId, source, lead, b) : undefined;
      // Told already, and not so any more: it stops counting here, and the tools keep it.
      if (had?.sent && had.sent !== told?.id) await tx.insert(withdrawnEvents).values({ workspaceId: m.workspaceId, eventId: had.sent }).onConflictDoNothing();
      // Back to what was told before, which must not be told twice.
      const back = told ? (await tx.delete(withdrawnEvents).where(and(eq(withdrawnEvents.workspaceId, m.workspaceId), eq(withdrawnEvents.eventId, told.id))).returning()).length > 0 : false;
      const [p] = e.profile ? await tx.select({ id: sql<string>`coalesce(${profiles.mergedInto}, ${profiles.id})` }).from(profiles).where(and(eq(profiles.workspaceId, m.workspaceId), eq(profiles.id, e.profile))) : [];
      const set = { person: p?.id ?? (e.passing ? PASSING : "") + (e.anon ?? ""), status: b.status, value: b.value, currency: b.currency, by: c.get("actor").email, at: deps.now(), sendAt: new Date(deps.now().getTime() + WAIT_MS), sent: back ? told!.id : null };
      const [saved] = await tx.insert(leadMarks).values({ workspaceId: m.workspaceId, eventId: lead, ...set }).onConflictDoUpdate({ target: [leadMarks.workspaceId, leadMarks.eventId], set }).returning();
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "lead.mark", b.status, { lead, ...(b.value !== null && { value: b.value, currency: b.currency }), was: had?.status ?? "new" });
      return saved!;
    });
    return c.json({ status: out.status, value: out.value, currency: out.currency, sendAt: out.sendAt, told: out.sent !== null });
  });
  return w;
}

async function markedSource(tx: Tx, ws: string, now: Date): Promise<string> {
  const find = () => tx.select({ id: sources.id }).from(sources).where(and(eq(sources.workspaceId, ws), eq(sources.name, MARKED), inArray(sources.type, ["connector"])));
  // One at a time, so two people marking their first lead never make two.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`marked:${ws}`}, 0))`);
  const [s] = await find();
  if (s) return s.id;
  const [made] = await tx.insert(sources).values({ workspaceId: ws, name: MARKED, type: "connector", module: "csv", writeKey: newWriteKey(), origins: [], createdAt: now }).returning({ id: sources.id });
  return made!.id;
}
