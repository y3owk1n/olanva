import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { hashSecret, sources, taggerSessions } from "@olanva/db";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";

// D24: the link lives 10 minutes and works once.
export const TAGGER_MINUTES = 10;

// B163, B167: a link that opens test on URL or the tagger on a page of the workspace's site.
export function taggerRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.post("/tagger", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({
        mode: z.enum(["test", "tag"]),
        url: z.url({ protocol: /^https?$/ }),
        event: z.string().min(1).max(200).optional(),
      }),
    );
    const page = new URL(b.url);
    const site = await c.get("ws")((tx) =>
      tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), isNull(sources.removedAt), eq(sources.type, "browser"))),
    );
    const match = site.find((s) => s.origins.includes(page.origin));
    if (!match)
      throw new ApiError(422, `${page.origin} is not one of your site's addresses. Add it to the browser source first`);
    const token = randomBytes(24).toString("base64url");
    const now = deps.now();
    const expiresAt = new Date(now.getTime() + TAGGER_MINUTES * 60_000);
    await c.get("ws")(async (tx) => {
      await tx.insert(taggerSessions).values({
        workspaceId: m.workspaceId,
        userId: c.get("actor").userId,
        sourceId: match.id,
        origin: page.origin,
        mode: b.mode,
        event: b.event ?? null,
        tokenHash: hashSecret(token),
        consoleUrl: deps.publicUrl.replace(/\/$/, ""),
        createdAt: now,
        expiresAt,
      });
      await audit(
        tx,
        m.workspaceId,
        c.get("actor"),
        now,
        b.mode === "test" ? "tagger.test" : "tagger.open",
        page.origin,
      );
    });
    // In the fragment, so it never reaches a server or a log line.
    page.hash = `ol-tagger=${token}`;
    return c.json({ url: page.href, expiresAt }, 201);
  });
  return w;
}
