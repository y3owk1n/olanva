import type { ShortLink } from "@olanva/api-types";
import { randomInt } from "node:crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { shortLinkDays, shortLinks, sources, type Tx } from "@olanva/db";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";

// No letters or digits that look alike, as people type them off a poster.
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const code = () => Array.from({ length: 7 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
const page = z.url({ protocol: /^https?$/ }).max(4000);

// The address a short link is on: the site it opens, or the first one there is.
export async function baseFor(deps: ApiDeps, tx: Tx, ws: string, to: string): Promise<string> {
  const sites = await tx
    .select({ origins: sources.origins, host: sources.collectHost })
    .from(sources)
    .where(and(eq(sources.workspaceId, ws), isNull(sources.removedAt), eq(sources.type, "browser")))
    .orderBy(asc(sources.createdAt));
  const origin = new URL(to).origin;
  const s = sites.find((x) => x.origins.includes(origin)) ?? sites.find((x) => x.host || x.origins.length);
  if (s) return s.host ? `https://${s.host}` : `${s.origins.includes(origin) ? origin : s.origins[0]}/_e`;
  if (deps.collectorUrl) return deps.collectorUrl.replace(/\/$/, "");
  throw new ApiError(400, "Add your website under Tracking first, as short links are on its address");
}
// A code taken already, in any workspace, is one try in billions.
export async function addLink(
  deps: ApiDeps,
  tx: Tx,
  ws: string,
  by: string,
  v: { name: string; to: string; other?: string },
) {
  const base = await baseFor(deps, tx, ws, v.to);
  for (let i = 0; i < 5; i++) {
    const [l] = await tx
      .insert(shortLinks)
      .values({ workspaceId: ws, code: code(), base, ...v, createdBy: by, createdAt: deps.now() })
      .onConflictDoNothing()
      .returning();
    if (l) return l;
  }
  throw new ApiError(409, "no free code was found, try again");
}

// B325: short links, on the site's own address where it forwards to the collector.
export function linkRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const uuid = (id: string) => {
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such link");
    return id;
  };

  w.get("/short-links", async (c) => {
    const ws = c.get("member").workspaceId;
    const since = new Date(deps.now().getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          id: shortLinks.id,
          code: shortLinks.code,
          base: shortLinks.base,
          name: shortLinks.name,
          to: shortLinks.to,
          createdAt: shortLinks.createdAt,
          clicks: sql<number>`coalesce(sum(${shortLinkDays.clicks}), 0)::int`,
          recent: sql<number>`coalesce(sum(${shortLinkDays.clicks}) filter (where ${shortLinkDays.day} >= ${since}), 0)::int`,
        })
        .from(shortLinks)
        .leftJoin(shortLinkDays, eq(shortLinkDays.linkId, shortLinks.id))
        .where(eq(shortLinks.workspaceId, ws))
        .groupBy(shortLinks.id)
        .orderBy(desc(shortLinks.createdAt))
        .limit(500),
    );
    return c.json(
      answer<{ links: ShortLink[] }>({
        links: rows.map(({ code: k, base, ...x }) => ({ ...x, url: `${base}/l/${k}` })),
      }),
    );
  });
  w.post("/short-links", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ name: z.string().trim().min(1).max(100), to: page }));
    const made = await c.get("ws")(async (tx) => {
      const l = await addLink(deps, tx, m.workspaceId, c.get("actor").email, b);
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "link.add", b.name, { to: b.to });
      return l;
    });
    return c.json({ id: made.id, url: `${made.base}/l/${made.code}` }, 201);
  });
  // A printed code can be sent somewhere else later.
  w.patch("/short-links/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const id = uuid(c.req.param("id"));
    const b = await body(c.req.raw, z.object({ to: page }));
    const [l] = await c.get("ws")(async (tx) => {
      const [busy] = await tx
        .select({ other: shortLinks.other })
        .from(shortLinks)
        .where(and(eq(shortLinks.workspaceId, m.workspaceId), eq(shortLinks.id, id)));
      if (busy?.other)
        throw new ApiError(409, "This link is testing two pages. End the test under Landing pages first");
      const r = await tx
        .update(shortLinks)
        .set(b)
        .where(and(eq(shortLinks.workspaceId, m.workspaceId), eq(shortLinks.id, id)))
        .returning({ name: shortLinks.name });
      if (r[0]) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "link.change", r[0].name, b);
      return r;
    });
    if (!l) throw new ApiError(404, "no such link");
    return c.json({ to: b.to });
  });
  w.delete("/short-links/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const id = uuid(c.req.param("id"));
    await c.get("ws")(async (tx) => {
      const [had] = await tx
        .delete(shortLinks)
        .where(and(eq(shortLinks.workspaceId, m.workspaceId), eq(shortLinks.id, id)))
        .returning({ name: shortLinks.name });
      if (had) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "link.remove", had.name);
    });
    return c.body(null, 204);
  });
  return w;
}
