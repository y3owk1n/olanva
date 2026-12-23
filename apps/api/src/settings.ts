import { workspaces } from "@olanva/db";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { type ApiDeps, ApiError, type Env, need } from "./context.js";
import { CURRENCY, reportIn } from "./money.js";
import { rulesFor, stricter } from "./rules.js";

export function settingRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.put("/settings", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z
        .object({
          name: z.string().trim().min(1).max(100).optional(),
          approvals: z.enum(["off", "all", "protected"]).optional(),
          kind: z.enum(["shop", "leads", "both"]).optional(),
          buyers: z.enum(["people", "companies", "both"]).optional(),
          currency: CURRENCY.optional(),
          margin: z.number().min(1).max(100).nullable().optional(),
        })
        .refine((s) => Object.keys(s).length > 0, { message: "nothing to change" }),
    );
    await c.get("ws")(async (tx) => {
      const { currency, margin, ...given } = b;
      const rest = { ...given, ...(margin !== undefined && { margin: margin === null ? null : String(margin) }) };
      const least = (await rulesFor(tx, m.workspaceId)).get(m.workspaceId)!.approvals;
      if (rest.approvals && stricter(rest.approvals, least) !== rest.approvals)
        throw new ApiError(
          409,
          `Your company asks for approval ${least === "all" ? "of every change" : "for ad platforms, conversion events and consent"}, so it can't ask for less here`,
        );
      if (currency) await reportIn(tx, m.workspaceId, currency);
      if (Object.keys(rest).length) await tx.update(workspaces).set(rest).where(eq(workspaces.id, m.workspaceId));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "settings", null, b);
    });
    return c.json(b);
  });
  return w;
}
