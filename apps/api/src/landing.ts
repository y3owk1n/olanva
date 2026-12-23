import type { Landing, LandingChecked } from "@olanva/api-types";
import { and, asc, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { landingPages, sources, type Tx } from "@olanva/db";
import { hostOf, landings, pathOf } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { model, windowFor } from "./insights.js";
import { look } from "./sources.js";

const MOST = 200;

// B331: the pages a business sends people to.
export function landingRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const window = windowFor(deps);
  const one = async (tx: Tx, ws: string, id: string) => {
    const [p] = z.uuid().safeParse(id).success
      ? await tx
          .select()
          .from(landingPages)
          .where(and(eq(landingPages.workspaceId, ws), eq(landingPages.id, id)))
      : [];
    if (!p) throw new ApiError(404, "no such page");
    return p;
  };
  const name = z.string().trim().max(100);

  w.get("/landing-pages", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    return c.json(
      answer<Landing>(
        await c.get("ws")(async (tx) => {
          const list = await tx
            .select()
            .from(landingPages)
            .where(eq(landingPages.workspaceId, ws))
            .orderBy(asc(landingPages.createdAt))
            .limit(MOST);
          const own = new Set(
            (
              await tx
                .select({ origins: sources.origins })
                .from(sources)
                .where(and(eq(sources.workspaceId, ws), eq(sources.type, "browser")))
            ).flatMap((s) => s.origins),
          );
          const { pages, ...r } = await landings(
            tx,
            await window(tx, ws, { days: q["days"], from: q["from"], to: q["to"], tz: q["tz"], view: q["view"] }),
            model(q),
            list,
          );
          return {
            ...r,
            pages: pages.map((p, i) => ({
              ...p,
              name: list[i]!.name,
              url: list[i]!.url,
              site: list[i]!.site,
              path: list[i]!.path,
              covered: own.has(new URL(list[i]!.url).origin),
            })),
          };
        }),
      ),
    );
  });
  w.post("/landing-pages", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({ name: name.default(""), url: z.url({ protocol: /^https?$/ }).max(2000) }),
    );
    // What follows a ? is one visit's, such as a campaign's tags.
    const u = new URL(b.url);
    const url = `${u.origin}${u.pathname}`;
    const [site, path] = [hostOf(url)!, pathOf(url)!];
    const made = await c.get("ws")(async (tx) => {
      if ((await tx.$count(landingPages, eq(landingPages.workspaceId, m.workspaceId))) >= MOST)
        throw new ApiError(400, `${MOST} pages is the most. Remove one you no longer use`);
      const [p] = await tx
        .insert(landingPages)
        .values({
          workspaceId: m.workspaceId,
          name: b.name || `${site}${path === "/" ? "" : path}`,
          url,
          site,
          path,
          createdBy: c.get("actor").email,
          createdAt: deps.now(),
        })
        .onConflictDoNothing()
        .returning({ id: landingPages.id, name: landingPages.name });
      if (!p) throw new ApiError(409, "That page is on your list already");
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "landing.add", p.name, { url });
      return p;
    });
    return c.json(made, 201);
  });
  w.patch("/landing-pages/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ name: name.min(1) }));
    await c.get("ws")(async (tx) => {
      const p = await one(tx, m.workspaceId, c.req.param("id"));
      await tx.update(landingPages).set(b).where(eq(landingPages.id, p.id));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "landing.rename", b.name, { from: p.name });
    });
    return c.json(b);
  });
  w.delete("/landing-pages/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    await c.get("ws")(async (tx) => {
      const p = await one(tx, m.workspaceId, c.req.param("id"));
      await tx.delete(landingPages).where(eq(landingPages.id, p.id));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "landing.remove", p.name);
    });
    return c.body(null, 204);
  });
  // Fetched only on a site an owner has listed, as anyone who edits can add a page.
  w.post("/landing-pages/:id/check", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const [p, s] = await c.get("ws")(async (tx) => {
      const found = await one(tx, m.workspaceId, c.req.param("id"));
      const sites = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), isNull(sources.removedAt), eq(sources.type, "browser")));
      return [found, sites.find((x) => x.origins.includes(new URL(found.url).origin))] as const;
    });
    if (!s)
      throw new ApiError(400, `${new URL(p.url).host} isn't one of your sites yet. An owner adds it under Sources`);
    return c.json(answer<LandingChecked>(await look(deps, m.workspaceId, s, p.url)));
  });
  return w;
}
