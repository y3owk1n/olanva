// The draft, from an edit to what is live and back.
import type { Draft, DraftPreview, TestResult, Version } from "@olanva/api-types";
import { configVersions } from "@olanva/db";
import { and, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { body } from "./body.js";
import { answer, type ApiDeps, ApiError, type Env, need } from "./context.js";
import { approve, discard, draftView, publish, putDraft, rebase, rollback } from "./drafts.js";
import { preview } from "./preview.js";
import { testSchema, vendorCheck, vendorTest } from "./vendor-test.js";

export function publishRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/draft", async (c) =>
    c.json(answer<Draft>(await c.get("ws")((tx) => draftView(deps, tx, c.get("member").workspaceId)))),
  );

  w.get("/preview", async (c) =>
    c.json(answer<DraftPreview>(await c.get("ws")((tx) => preview(deps, tx, c.get("member").workspaceId)))),
  );

  w.post("/destinations/:name/check", async (c) => {
    need(c.get("member"), "edit");
    return c.json(await c.get("ws")((tx) => vendorCheck(deps, tx, c.get("member").workspaceId, c.req.param("name"))));
  });

  w.post("/destinations/:name/test", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(c.req.raw, testSchema);
    return c.json(
      answer<TestResult>(
        await c.get("ws")((tx) =>
          vendorTest(deps, tx, c.get("member").workspaceId, c.get("actor"), c.req.param("name"), b),
        ),
      ),
    );
  });

  w.put("/draft", async (c) => {
    need(c.get("member"), "edit");
    const { config, revision } = await body(c.req.raw, z.object({ config: z.unknown(), revision: z.number().int() }));
    return c.json(
      await c.get("ws")((tx) => putDraft(deps, tx, c.get("member").workspaceId, c.get("actor"), config, revision)),
    );
  });

  w.post("/draft/discard", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(
      c.req.raw,
      z.object({ items: z.array(z.string()).min(1).optional(), revision: z.number().int() }),
    );
    return c.json(await c.get("ws")((tx) => discard(deps, tx, c.get("member").workspaceId, c.get("actor"), b)));
  });

  w.post("/draft/rebase", async (c) => {
    need(c.get("member"), "edit");
    return c.json(await c.get("ws")((tx) => rebase(deps, tx, c.get("member").workspaceId, c.get("actor"))));
  });

  w.post("/approvals", async (c) => {
    const m = c.get("member");
    if (!m.approver || !["owner", "marketer"].includes(m.role))
      throw new ApiError(403, "you do not have the approver permission");
    const { items } = await body(c.req.raw, z.object({ items: z.record(z.string(), z.string()) }));
    return c.json(await c.get("ws")((tx) => approve(deps, tx, m.workspaceId, c.get("actor"), items)));
  });

  w.post("/publish", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(
      c.req.raw,
      z.object({ items: z.array(z.string()).optional(), note: z.string().max(500).optional() }),
    );
    return c.json(await c.get("ws")((tx) => publish(deps, tx, c.get("member").workspaceId, c.get("actor"), b)));
  });

  w.post("/rollback", async (c) => {
    need(c.get("member"), "edit");
    const b = await body(c.req.raw, z.object({ version: z.number().int(), reason: z.string().trim().min(1).max(500) }));
    return c.json(await c.get("ws")((tx) => rollback(deps, tx, c.get("member").workspaceId, c.get("actor"), b)));
  });

  w.get("/versions", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          version: configVersions.version,
          kind: configVersions.kind,
          author: configVersions.author,
          publishedAt: configVersions.publishedAt,
          changes: configVersions.changes,
          note: configVersions.note,
        })
        .from(configVersions)
        .where(eq(configVersions.workspaceId, c.get("member").workspaceId))
        .orderBy(desc(configVersions.version)),
    );
    return c.json(answer<{ versions: Version[] }>({ versions: rows }));
  });

  w.get("/versions/:n", async (c) => {
    const [v] = await c.get("ws")((tx) =>
      tx
        .select()
        .from(configVersions)
        .where(
          and(
            eq(configVersions.workspaceId, c.get("member").workspaceId),
            eq(configVersions.version, Number(c.req.param("n"))),
          ),
        ),
    );
    if (!v) throw new ApiError(404, "no such version");
    return c.json({ version: v });
  });
  return w;
}
