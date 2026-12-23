import { randomBytes } from "node:crypto";
import { configSchema, pageRules } from "@olanva/config";
import { CAN, access, asSystem, drafts, hashSecret, sources, taggerSessions } from "@olanva/db";
import { published } from "@olanva/intake";
import { and, eq, isNull } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { type Deps, readJson } from "./deps.js";

export function taggerRoutes(app: Hono, deps: Deps): void {
  const { db } = deps;
  // B163, B167: test on URL and the tagger on the live site. The console's link carries a token,
  // swapped here once for a session secret. Every call is checked on this clock, against the
  // page's origin, and against the member's role now.
  type Tagger = typeof taggerSessions.$inferSelect;
  const EXPIRED = "This tagger link has expired or was already used. Open it again from Olanva.";
  async function refuse(c: Context, row: Tagger | undefined): Promise<Response | null> {
    if (!row || row.expiresAt.getTime() <= deps.now().getTime()) return c.json({ error: EXPIRED }, 401);
    if (c.req.header("origin") !== row.origin)
      return c.json({ error: "this tagger session belongs to another site" }, 403);
    const [source, member] = await asSystem(
      db,
      async (tx) =>
        [
          await tx
            .select({ origins: sources.origins })
            .from(sources)
            .where(and(eq(sources.id, row.sourceId), isNull(sources.removedAt))),
          await tx
            .select({ role: access.role })
            .from(access)
            .where(and(eq(access.workspaceId, row.workspaceId), eq(access.userId, row.userId))),
        ] as const,
    );
    if (!source[0]?.origins.includes(row.origin))
      return c.json({ error: "this site is no longer one of the workspace's addresses" }, 403);
    if (!member[0] || !(CAN.edit as readonly string[]).includes(member[0].role))
      return c.json({ error: "you can no longer edit this workspace" }, 403);
    return null;
  }

  app.post("/v1/tagger/session", async (c) => {
    const parsed = z.object({ token: z.string().min(1).max(100) }).safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "invalid tagger token" }, 400);
    const tokenHash = hashSecret(parsed.data.token);
    const [row] = await asSystem(db, (tx) =>
      tx
        .select()
        .from(taggerSessions)
        .where(and(eq(taggerSessions.tokenHash, tokenHash), isNull(taggerSessions.secretHash))),
    );
    const refused = await refuse(c, row);
    if (refused) return refused;
    const secret = randomBytes(32).toString("base64url");
    // The secret column is set once, so a second use of the link finds nothing.
    const won = await asSystem(db, (tx) =>
      tx
        .update(taggerSessions)
        .set({ secretHash: hashSecret(secret) })
        .where(and(eq(taggerSessions.id, row!.id), isNull(taggerSessions.secretHash)))
        .returning({ id: taggerSessions.id }),
    );
    if (won.length === 0) return c.json({ error: EXPIRED }, 401);
    return c.json({ secret, mode: row!.mode, expiresAt: row!.expiresAt });
  });

  // The draft's rules and the planned event names. Nothing about destinations or connections.
  app.post("/v1/tagger/rules", async (c) => {
    const secret = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const [row] = secret
      ? await asSystem(db, (tx) =>
          tx
            .select()
            .from(taggerSessions)
            .where(eq(taggerSessions.secretHash, hashSecret(secret))),
        )
      : [];
    const refused = await refuse(c, row);
    if (refused) return refused;
    const [draft] = await asSystem(db, (tx) =>
      tx.select({ body: drafts.body }).from(drafts).where(eq(drafts.workspaceId, row!.workspaceId)),
    );
    const config = draft ? configSchema.parse(draft.body) : (await published(deps, row!.workspaceId)).config;
    return c.json({
      mode: row!.mode,
      expiresAt: row!.expiresAt,
      rules: pageRules(config),
      events: Object.keys(config.plan)
        .filter((k) => k !== "*")
        .sort(),
      event: row!.event,
      console: `${row!.consoleUrl}/w/${row!.workspaceId}/tracking`,
    });
  });
}
