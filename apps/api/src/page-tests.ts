import type { PageTest } from "@olanva/api-types";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { pageTests, shortLinks, workspaces, type Tx } from "@olanva/db";
import { testOf } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { addLink } from "./links.js";

const page = z.url({ protocol: /^https?$/ }).max(2000);

// B335: two landing pages behind one link, until someone keeps the better one.
export function pageTestRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const one = async (tx: Tx, ws: string, id: string) => {
    const [t] = z.uuid().safeParse(id).success
      ? await tx
          .select()
          .from(pageTests)
          .where(and(eq(pageTests.workspaceId, ws), eq(pageTests.id, id)))
      : [];
    if (!t) throw new ApiError(404, "no such test");
    return t;
  };
  w.get("/page-tests", async (c) => {
    const ws = c.get("member").workspaceId;
    return c.json(
      answer<{ tests: PageTest[] }>(
        await c.get("ws")(async (tx) => {
          const rows = await tx
            .select({ t: pageTests, code: shortLinks.code, base: shortLinks.base })
            .from(pageTests)
            .innerJoin(shortLinks, eq(shortLinks.id, pageTests.linkId))
            .where(eq(pageTests.workspaceId, ws))
            .orderBy(desc(pageTests.startedAt))
            .limit(20);
          const tests = [];
          for (const { t, code, base } of rows) {
            const r = await testOf(tx, ws, {
              code,
              side: t.side,
              from: t.startedAt.getTime(),
              to: (t.endedAt ?? deps.now()).getTime(),
            });
            tests.push({
              id: t.id,
              name: t.name,
              url: `${base}/l/${code}`,
              side: t.side,
              startedAt: t.startedAt,
              endedAt: t.endedAt,
              kept: t.kept,
              state: r.state,
              chance: r.chance,
              currency: r.currency,
              a: { url: t.a, ...r.a },
              b: { url: t.b, ...r.b },
            });
          }
          return { tests };
        }),
      ),
    );
  });
  w.post("/page-tests", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({
        name: z.string().trim().min(1).max(100),
        a: page,
        b: page,
        side: z.enum(["shop", "leads"]).optional(),
      }),
    );
    if (b.a === b.b) throw new ApiError(400, "Pick two different pages");
    const made = await c.get("ws")(async (tx) => {
      const [ws] = await tx.select({ kind: workspaces.kind }).from(workspaces).where(eq(workspaces.id, m.workspaceId));
      const side = ws!.kind === "both" ? (b.side ?? "shop") : ws!.kind;
      const by = c.get("actor").email;
      const l = await addLink(deps, tx, m.workspaceId, by, { name: b.name, to: b.a, other: b.b });
      const [t] = await tx
        .insert(pageTests)
        .values({
          workspaceId: m.workspaceId,
          linkId: l.id,
          name: b.name,
          a: b.a,
          b: b.b,
          side,
          startedAt: deps.now(),
          createdBy: by,
        })
        .returning({ id: pageTests.id });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "test.start", b.name, { a: b.a, b: b.b });
      return { id: t!.id, url: `${l.base}/l/${l.code}` };
    });
    return c.json(made, 201);
  });
  // The link goes on working, and opens the one kept.
  w.post("/page-tests/:id/end", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const { keep } = await body(c.req.raw, z.object({ keep: z.enum(["a", "b"]) }));
    await c.get("ws")(async (tx) => {
      const t = await one(tx, m.workspaceId, c.req.param("id"));
      if (t.endedAt) throw new ApiError(409, "This test has ended already");
      await tx.update(pageTests).set({ endedAt: deps.now(), kept: keep }).where(eq(pageTests.id, t.id));
      await tx.update(shortLinks).set({ to: t[keep], other: null }).where(eq(shortLinks.id, t.linkId));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "test.end", t.name, { kept: t[keep] });
    });
    return c.body(null, 204);
  });
  // Only the record of one that has ended. Its link stays.
  w.delete("/page-tests/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    await c.get("ws")(async (tx) => {
      const t = await one(tx, m.workspaceId, c.req.param("id"));
      if (!t.endedAt) throw new ApiError(409, "End the test first, so its link knows which page to open");
      await tx.delete(pageTests).where(eq(pageTests.id, t.id));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "test.remove", t.name);
    });
    return c.body(null, 204);
  });
  return w;
}
