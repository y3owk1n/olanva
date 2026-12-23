import type { Replay } from "@olanva/api-types";
import { replays } from "@olanva/db";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { type ApiDeps, ApiError, type Env, answer, need } from "./context.js";
import { published } from "./published.js";

// Sending again what failed, or what came in a range of time.
export function replayRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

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
