// A workspace's API keys.
import { answer } from "./context.js";
import type { ApiKey } from "@olanva/api-types";
import { hint } from "@olanva/config";
import { apiKeys, hashSecret, newApiKey } from "@olanva/db";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { body } from "./body.js";
import type { ApiDeps, Env } from "./context.js";

export function keyRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  // An API key acts as its user, with their role in this workspace.
  w.get("/keys", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          last4: apiKeys.last4,
          reports: apiKeys.reports,
          createdAt: apiKeys.createdAt,
          lastUsedAt: apiKeys.lastUsedAt,
        })
        .from(apiKeys)
        .where(and(eq(apiKeys.workspaceId, c.get("member").workspaceId), eq(apiKeys.userId, c.get("actor").userId)))
        .orderBy(desc(apiKeys.createdAt)),
    );
    return c.json(answer<{ keys: ApiKey[] }>({ keys: rows }));
  });

  w.post("/keys", async (c) => {
    const m = c.get("member");
    const { name, reports } = await body(
      c.req.raw,
      z.object({ name: z.string().trim().min(1).max(100), reports: z.boolean().default(false) }),
    );
    const key = newApiKey();
    const [k] = await c.get("ws")((tx) =>
      tx
        .insert(apiKeys)
        .values({
          workspaceId: m.workspaceId,
          userId: c.get("actor").userId,
          name,
          reports,
          hash: hashSecret(key),
          last4: hint(key),
          createdAt: deps.now(),
        })
        .returning({ id: apiKeys.id }),
    );
    return c.json({ id: k!.id, name, key }, 201);
  });

  w.delete("/keys/:id", async (c) => {
    await c.get("ws")((tx) =>
      tx.delete(apiKeys).where(and(eq(apiKeys.id, c.req.param("id")), eq(apiKeys.userId, c.get("actor").userId))),
    );
    return c.body(null, 204);
  });
  return w;
}
