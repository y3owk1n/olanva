import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { goals } from "@olanva/db";
import { goalsOf, isMoney, measured, MEASURES, monthOf, reportingCurrency, type Measure } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";
import { timeZone } from "./insights.js";

// B333: this month's goals and how they are going. Read by whoever sees the numbers, a client's link too.
export function goalList(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/goals", async (c) =>
    c.json({ goals: await c.get("ws")((tx) => goalsOf(tx, c.get("member").workspaceId, deps.now().getTime())) }),
  );
  return w;
}

export function goalRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.route("/", goalList(deps));
  // What last month did, to set a goal by.
  w.get("/goals/last", async (c) => {
    const tz = timeZone(c.req.query("tz") ?? "UTC");
    const { first } = monthOf(deps.now().getTime(), tz);
    const to = new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const { values, currency } = await c.get("ws")((tx) =>
      measured(
        tx,
        c.get("member").workspaceId,
        { from: `${to.slice(0, 8)}01`, to },
        tz,
        deps.now().getTime(),
        MEASURES,
      ),
    );
    return c.json({ values, currency });
  });
  // One left out stays, and null takes it away.
  w.put("/goals", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({
        tz: z.string().max(100),
        goals: z.partialRecord(z.enum(MEASURES), z.number().positive().max(1e12).nullable()),
      }),
    );
    const tz = timeZone(b.tz);
    await c.get("ws")(async (tx) => {
      const { currency } = await reportingCurrency(tx, m.workspaceId);
      for (const [measure, amount] of Object.entries(b.goals) as [Measure, number | null][]) {
        if (amount === null)
          await tx.delete(goals).where(and(eq(goals.workspaceId, m.workspaceId), eq(goals.measure, measure)));
        else {
          if (isMoney(measure) && !currency)
            throw new ApiError(400, "Say which currency you report in first, under Settings, Money");
          const set = {
            amount,
            currency: isMoney(measure) ? currency : null,
            tz,
            setBy: c.get("actor").email,
            setAt: deps.now(),
          };
          await tx
            .insert(goals)
            .values({ workspaceId: m.workspaceId, measure, ...set })
            .onConflictDoUpdate({ target: [goals.workspaceId, goals.measure], set });
        }
      }
      // A month begins once for all of them.
      await tx.update(goals).set({ tz }).where(eq(goals.workspaceId, m.workspaceId));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "goals.set", "goals", b.goals);
    });
    return c.body(null, 204);
  });
  return w;
}
