import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gte, isNull, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { decryptSecrets, encryptSecrets } from "@olanva/config";
import { asSystem, hashSecret, inWorkspace, notes, shares, workspaces } from "@olanva/db";
import { isCost, type Goal } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";
import { goalList } from "./goals.js";
import { ends } from "./groups.js";
import { insightRoutes } from "./insights.js";
import { remember } from "./remember.js";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

// B322: read by whoever sees the numbers, a client's link too.
export function noteList() {
  const w = new Hono<Env>();
  w.get("/notes", async (c) => {
    const from = c.req.query("from") ?? "";
    const rows = await c.get("ws")((tx) => tx.select({ id: notes.id, day: notes.day, text: notes.text, by: notes.by }).from(notes).where(and(eq(notes.workspaceId, c.get("member").workspaceId), DAY.test(from) ? gte(notes.day, from) : undefined)).orderBy(asc(notes.day), asc(notes.createdAt)).limit(500));
    return c.json({ notes: rows });
  });
  return w;
}

export function shareRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.route("/", noteList());
  w.post("/notes", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ day: z.iso.date(), text: z.string().trim().min(1).max(200) }));
    const [n] = await c.get("ws")(async (tx) => {
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "note.add", b.text, { day: b.day });
      return tx.insert(notes).values({ workspaceId: m.workspaceId, ...b, by: c.get("actor").email, createdAt: deps.now() }).returning({ id: notes.id });
    });
    return c.json({ id: n!.id }, 201);
  });
  w.delete("/notes/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    if (!z.uuid().safeParse(c.req.param("id")).success) throw new ApiError(404, "no such note");
    await c.get("ws")(async (tx) => {
      const [had] = await tx.delete(notes).where(and(eq(notes.workspaceId, m.workspaceId), eq(notes.id, c.req.param("id")))).returning({ text: notes.text });
      if (had) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "note.remove", had.text);
    });
    return c.body(null, 204);
  });

  const link = (token: string) => `${deps.publicUrl.replace(/\/$/, "")}/s/${token}`;
  w.get("/shares", async (c) => {
    need(c.get("member"), "edit");
    const rows = await c.get("ws")((tx) => tx.select().from(shares).where(eq(shares.workspaceId, c.get("member").workspaceId)).orderBy(desc(shares.createdAt)));
    return c.json({ shares: rows.map((s) => ({ id: s.id, name: s.name, url: link(decryptSecrets(deps.secretKey, s.sealed)["token"]!), spend: s.spend, until: s.until, createdBy: s.createdBy, seenAt: s.seenAt, over: !!s.until && s.until <= deps.now() })) });
  });
  w.post("/shares", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ name: z.string().trim().min(1).max(100), spend: z.boolean().default(false), until: z.iso.datetime({ offset: true }).nullable().default(null) }));
    const token = randomBytes(24).toString("base64url");
    await c.get("ws")(async (tx) => {
      await tx.insert(shares).values({ workspaceId: m.workspaceId, name: b.name, spend: b.spend, until: ends(b.until, deps.now()), hash: hashSecret(token), sealed: encryptSecrets(deps.secretKey, { token }), createdBy: c.get("actor").email, createdAt: deps.now() });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "share.add", b.name, { spend: b.spend, until: b.until });
    });
    return c.json({ url: link(token) }, 201);
  });
  w.delete("/shares/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    if (!z.uuid().safeParse(c.req.param("id")).success) throw new ApiError(404, "no such link");
    await c.get("ws")(async (tx) => {
      const [had] = await tx.delete(shares).where(and(eq(shares.workspaceId, m.workspaceId), eq(shares.id, c.req.param("id")))).returning({ name: shares.name });
      if (had) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "share.remove", had.name);
    });
    return c.body(null, 204);
  });
  return w;
}

// B323: what a link opens, for someone with no account: Performance, its splits and its notes, and
// nothing else. It acts as the reports role (B307), so it never says who anyone is.
const SHOWN = new Set(["", "performance", "breakdown", "returning", "times", "notes", "goals"]);
export function openShare(deps: ApiDeps) {
  const app = new Hono<Env & { Variables: { spend: boolean; about: object } }>();
  app.use("/:token/*", async (c, next) => {
    const token = c.req.param("token");
    const now = deps.now();
    const found = await asSystem(deps.db, async (tx) => {
      const [s] = await tx.select({ s: shares, name: workspaces.name, kind: workspaces.kind, buyers: workspaces.buyers, currency: workspaces.currency }).from(shares).innerJoin(workspaces, eq(workspaces.id, shares.workspaceId)).where(eq(shares.hash, hashSecret(token)));
      if (!s || (s.s.until && s.s.until <= now)) return undefined;
      // Once a while is enough to tell whether anyone looks.
      await tx.update(shares).set({ seenAt: now }).where(and(eq(shares.id, s.s.id), or(isNull(shares.seenAt), lt(shares.seenAt, new Date(now.getTime() - 60_000)))));
      return s;
    });
    if (!found) throw new ApiError(404, "This link was turned off, or it has ended. Ask whoever sent it for a new one");
    if (c.req.method !== "GET" || !SHOWN.has(c.req.path.split("/").slice(5).join("/"))) throw new ApiError(404, "no such route");
    const ws = found.s.workspaceId;
    c.set("member", { workspaceId: ws, role: "reports", approver: false });
    c.set("ws", (fn) => inWorkspace(deps.db, ws, fn));
    c.set("spend", found.s.spend);
    c.set("about", { name: found.name, kind: found.kind, buyers: found.buyers, currency: found.currency, spend: found.s.spend });
    return next();
  });
  app.get("/:token/", (c) => c.json(c.get("about")));
  // What the ads cost is taken out here, whatever the page would do with it.
  app.use("/:token/performance", async (c, next) => {
    await next();
    if (c.get("spend") || c.res.status !== 200) return;
    const p = (await c.res.json()) as { totals: { spend: number }; previous: { spend: number } | null; series: { spend: number; previous: { spend: number } | null }[]; spend: unknown };
    p.spend = null;
    for (const t of [p.totals, p.previous, ...p.series, ...p.series.map((d) => d.previous)]) if (t) t.spend = 0;
    c.res = c.json(p);
  });
  if (deps.remember) {
    const { answers } = remember(deps.remember, async () => "");
    for (const page of ["performance", "breakdown", "returning", "times"]) app.use(`/:token/${page}`, answers);
  }
  app.route("/:token", insightRoutes(deps));
  // What ads cost for each sale says what they cost.
  app.use("/:token/goals", async (c, next) => {
    await next();
    if (c.get("spend") || c.res.status !== 200) return;
    const g = (await c.res.json()) as { goals: Goal[] };
    c.res = c.json({ goals: g.goals.filter((x) => !isCost(x.measure)) });
  });
  app.route("/:token", goalList(deps));
  app.route("/:token", noteList());
  return app;
}
