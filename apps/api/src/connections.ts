// The accounts a workspace sends to and reads from, with their keys.
import type { Connection } from "@olanva/api-types";
import { connectors } from "@olanva/catalogue";
import { decryptSecrets, encryptSecrets, hint } from "@olanva/config";
import { connections, sources } from "@olanva/db";
import { and, asc, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "./audit.js";
import { needTool } from "./availability.js";
import { body } from "./body.js";
import { answer, type ApiDeps, ApiError, type Env, need } from "./context.js";
import { draftView, published } from "./drafts.js";

export function connectionRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  // B124: secrets go in, only their last four characters come out.
  // Connections are write-once (D32). A new secret goes in a new connection that the
  // draft points at, so it is approved and published like any other change.
  w.get("/connections", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          name: connections.name,
          module: connections.module,
          hints: connections.hints,
          updatedBy: connections.updatedBy,
          updatedAt: connections.updatedAt,
        })
        .from(connections)
        .where(and(eq(connections.workspaceId, c.get("member").workspaceId), isNull(connections.deletedAt)))
        .orderBy(asc(connections.name)),
    );
    return c.json(answer<{ connections: Connection[] }>({ connections: rows }));
  });

  w.put("/connections/:name", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const name = c.req.param("name");
    if (!/^[a-z][a-z0-9_-]{0,62}$/.test(name))
      throw new ApiError(400, "a connection name is lowercase letters, digits, - and _");
    const b = await body(
      c.req.raw,
      z.object({
        module: z.string(),
        secrets: z.record(z.string(), z.string().min(1)),
        copyFrom: z.string().optional(),
      }),
    );
    // A vendor that is both a destination and a source (a CRM) has one connection for both.
    const [dest, src] = [deps.catalogue[b.module], connectors[b.module]];
    const module = dest ?? src;
    if (!module) throw new ApiError(400, `no module named ${b.module}`);
    const allowed = [...(dest?.secrets ?? []), ...(src?.secrets ?? [])];
    for (const k of Object.keys(b.secrets))
      if (!allowed.includes(k)) throw new ApiError(400, `${module.title} has no secret named ${k}`);
    const now = deps.now();
    const hints = await c.get("ws")(async (tx) => {
      await needTool(tx, m.workspaceId, b.module);
      const [taken] = await tx
        .select({ deletedAt: connections.deletedAt })
        .from(connections)
        .where(and(eq(connections.workspaceId, m.workspaceId), eq(connections.name, name)));
      if (taken?.deletedAt)
        throw new ApiError(
          409,
          `a connection named ${name} was deleted, and a name is never used twice. Pick a new name`,
        );
      if (taken)
        throw new ApiError(
          409,
          `a connection named ${name} exists, and a saved connection never changes. Save the new secret under a new name and point the draft at it`,
        );
      let secrets = b.secrets;
      if (b.copyFrom) {
        const [from] = await tx
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.workspaceId, m.workspaceId),
              eq(connections.name, b.copyFrom),
              isNull(connections.deletedAt),
            ),
          );
        if (!from || from.module !== b.module)
          throw new ApiError(400, `no ${module.title} connection named ${b.copyFrom}`);
        secrets = { ...decryptSecrets(deps.secretKey, from.secrets), ...b.secrets };
      }
      const hints = Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, hint(v)]));
      const values = {
        module: b.module,
        secrets: encryptSecrets(deps.secretKey, secrets),
        hints,
        updatedBy: c.get("actor").email,
        updatedAt: now,
      };
      await tx.insert(connections).values({ workspaceId: m.workspaceId, name, ...values });
      await audit(tx, m.workspaceId, c.get("actor"), now, "connection.set", name, {
        module: b.module,
        keys: Object.keys(b.secrets),
        ...(b.copyFrom ? { copyFrom: b.copyFrom } : {}),
      });
      return hints;
    });
    return c.json({ name, module: b.module, hints });
  });

  w.delete("/connections/:name", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    await c.get("ws")(async (tx) => {
      // In use now or about to be. An older version that needs it can no longer be rolled back to.
      const { config } = await published(tx, m.workspaceId);
      const draft = await draftView(deps, tx, m.workspaceId);
      const user = [...Object.entries(config.destinations), ...Object.entries(draft.config.destinations)].find(
        ([, d]) => d.connection === c.req.param("name"),
      );
      if (user) throw new ApiError(409, `the destination ${user[0]} uses ${c.req.param("name")}`);
      const [source] = await tx
        .select({ name: sources.name })
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.connection, c.req.param("name"))));
      if (source) throw new ApiError(409, `the source ${source.name} uses ${c.req.param("name")}`);
      await tx
        .update(connections)
        .set({ secrets: encryptSecrets(deps.secretKey, {}), hints: {}, deletedAt: deps.now() })
        .where(
          and(
            eq(connections.workspaceId, m.workspaceId),
            eq(connections.name, c.req.param("name")),
            isNull(connections.deletedAt),
          ),
        );
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "connection.remove", c.req.param("name"));
    });
    return c.body(null, 204);
  });
  return w;
}
