import type { Note, SavedFilter, Share } from "@olanva/api-types";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gte, isNull, lt, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { decryptSecrets, encryptSecrets } from "@olanva/config";
import { asSystem, hashSecret, inWorkspace, notes, savedFilters, shares, workspaces } from "@olanva/db";
import { FACTS, isCost, type Goal, type Spend, type Totals } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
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
    const rows = await c.get("ws")((tx) =>
      tx
        .select({ id: notes.id, day: notes.day, text: notes.text, by: notes.by })
        .from(notes)
        .where(
          and(eq(notes.workspaceId, c.get("member").workspaceId), DAY.test(from) ? gte(notes.day, from) : undefined),
        )
        .orderBy(asc(notes.day), asc(notes.createdAt))
        .limit(500),
    );
    return c.json(answer<{ notes: Note[] }>({ notes: rows }));
  });
  return w;
}

export function shareRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.route("/", noteList());
  // B338: filters someone named, to pick again.
  w.get("/filters", async (c) =>
    c.json(
      answer<{ filters: SavedFilter[] }>({
        filters: await c.get("ws")((tx) =>
          tx
            .select({ id: savedFilters.id, name: savedFilters.name, only: savedFilters.only })
            .from(savedFilters)
            .where(eq(savedFilters.workspaceId, c.get("member").workspaceId))
            .orderBy(asc(savedFilters.name)),
        ),
      }),
    ),
  );
  w.post("/filters", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({
        name: z.string().trim().min(1).max(60),
        only: z
          .partialRecord(z.enum(FACTS), z.string().max(500))
          .refine((o) => Object.keys(o).length > 0, "nothing to save"),
      }),
    );
    await c.get("ws")(async (tx) => {
      const only = b.only as Record<string, string>;
      if ((await tx.$count(savedFilters, eq(savedFilters.workspaceId, m.workspaceId))) >= 100)
        throw new ApiError(400, "100 is the most. Remove one you no longer use");
      await tx
        .insert(savedFilters)
        .values({
          workspaceId: m.workspaceId,
          name: b.name,
          only,
          createdBy: c.get("actor").email,
          createdAt: deps.now(),
        })
        .onConflictDoUpdate({ target: [savedFilters.workspaceId, savedFilters.name], set: { only } });
    });
    return c.body(null, 201);
  });
  w.delete("/filters/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    if (!z.uuid().safeParse(c.req.param("id")).success) throw new ApiError(404, "no such filter");
    await c.get("ws")((tx) =>
      tx
        .delete(savedFilters)
        .where(and(eq(savedFilters.workspaceId, m.workspaceId), eq(savedFilters.id, c.req.param("id")))),
    );
    return c.body(null, 204);
  });
  w.post("/notes", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ day: z.iso.date(), text: z.string().trim().min(1).max(200) }));
    const [n] = await c.get("ws")(async (tx) => {
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "note.add", b.text, { day: b.day });
      return tx
        .insert(notes)
        .values({ workspaceId: m.workspaceId, ...b, by: c.get("actor").email, createdAt: deps.now() })
        .returning({ id: notes.id });
    });
    return c.json({ id: n!.id }, 201);
  });
  w.delete("/notes/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    if (!z.uuid().safeParse(c.req.param("id")).success) throw new ApiError(404, "no such note");
    await c.get("ws")(async (tx) => {
      const [had] = await tx
        .delete(notes)
        .where(and(eq(notes.workspaceId, m.workspaceId), eq(notes.id, c.req.param("id"))))
        .returning({ text: notes.text });
      if (had) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "note.remove", had.text);
    });
    return c.body(null, 204);
  });

  const link = (token: string) => `${deps.publicUrl.replace(/\/$/, "")}/s/${token}`;
  w.get("/shares", async (c) => {
    need(c.get("member"), "edit");
    const rows = await c.get("ws")((tx) =>
      tx
        .select()
        .from(shares)
        .where(eq(shares.workspaceId, c.get("member").workspaceId))
        .orderBy(desc(shares.createdAt)),
    );
    return c.json(
      answer<{ shares: Share[] }>({
        shares: rows.map((s) => ({
          id: s.id,
          name: s.name,
          url: link(decryptSecrets(deps.secretKey, s.sealed)["token"]!),
          spend: s.spend,
          site: s.site,
          until: s.until,
          createdBy: s.createdBy,
          seenAt: s.seenAt,
          over: !!s.until && s.until <= deps.now(),
        })),
      }),
    );
  });
  w.post("/shares", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({
        name: z.string().trim().min(1).max(100),
        spend: z.boolean().default(false),
        site: z
          .url({ protocol: /^https$/, message: "a site such as https://portal.example" })
          .nullable()
          .default(null),
        until: z.iso.datetime({ offset: true }).nullable().default(null),
      }),
    );
    const token = randomBytes(24).toString("base64url");
    await c.get("ws")(async (tx) => {
      await tx.insert(shares).values({
        workspaceId: m.workspaceId,
        name: b.name,
        spend: b.spend,
        site: b.site && new URL(b.site).origin,
        until: ends(b.until, deps.now()),
        hash: hashSecret(token),
        sealed: encryptSecrets(deps.secretKey, { token }),
        createdBy: c.get("actor").email,
        createdAt: deps.now(),
      });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "share.add", b.name, {
        spend: b.spend,
        site: b.site,
        until: b.until,
      });
    });
    return c.json({ url: link(token) }, 201);
  });
  w.delete("/shares/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    if (!z.uuid().safeParse(c.req.param("id")).success) throw new ApiError(404, "no such link");
    await c.get("ws")(async (tx) => {
      const [had] = await tx
        .delete(shares)
        .where(and(eq(shares.workspaceId, m.workspaceId), eq(shares.id, c.req.param("id"))))
        .returning({ name: shares.name });
      if (had) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "share.remove", had.name);
    });
    return c.body(null, 204);
  });
  return w;
}

// B337: the site a live link may be shown inside, or none.
export async function framedBy(deps: ApiDeps, token: string): Promise<string | undefined> {
  if (!/^[\w-]{32}$/.test(token)) return undefined;
  const [s] = await asSystem(deps.db, (tx) =>
    tx
      .select({ site: shares.site, until: shares.until })
      .from(shares)
      .where(eq(shares.hash, hashSecret(token))),
  );
  return s?.site && (!s.until || s.until > deps.now()) ? s.site : undefined;
}

// B323: what a link opens, for someone with no account: Performance, its splits and its notes, and
// nothing else. It acts as the reports role (B307), so it never says who anyone is.
const SHOWN = new Set([
  "",
  "performance",
  "breakdown",
  "returning",
  "heard",
  "helped",
  "worth",
  "times",
  "notes",
  "goals",
]);
export function openShare(deps: ApiDeps) {
  const app = new Hono<Env & { Variables: { spend: boolean; about: object } }>();
  app.use("/:token/*", async (c, next) => {
    const token = c.req.param("token");
    const now = deps.now();
    const found = await asSystem(deps.db, async (tx) => {
      const [s] = await tx
        .select({
          s: shares,
          name: workspaces.name,
          kind: workspaces.kind,
          buyers: workspaces.buyers,
          currency: workspaces.currency,
        })
        .from(shares)
        .innerJoin(workspaces, eq(workspaces.id, shares.workspaceId))
        .where(eq(shares.hash, hashSecret(token)));
      if (!s || (s.s.until && s.s.until <= now)) return undefined;
      // Once a while is enough to tell whether anyone looks.
      await tx
        .update(shares)
        .set({ seenAt: now })
        .where(
          and(eq(shares.id, s.s.id), or(isNull(shares.seenAt), lt(shares.seenAt, new Date(now.getTime() - 60_000)))),
        );
      return s;
    });
    if (!found) throw new ApiError(404, "This link was turned off, or it has ended. Ask whoever sent it for a new one");
    if (c.req.method !== "GET" || !SHOWN.has(c.req.path.split("/").slice(5).join("/")))
      throw new ApiError(404, "no such route");
    const ws = found.s.workspaceId;
    c.set("member", { workspaceId: ws, role: "reports", approver: false });
    c.set("ws", (fn) => inWorkspace(deps.db, ws, fn));
    c.set("spend", found.s.spend);
    c.set("about", {
      name: found.name,
      kind: found.kind,
      buyers: found.buyers,
      currency: found.currency,
      spend: found.s.spend,
    });
    return next();
  });
  app.get("/:token/", (c) => c.json(c.get("about")));
  // What the business keeps of a sale is nobody else's to know (B348).
  app.use("/:token/performance", async (c, next) => {
    await next();
    if (c.res.status !== 200) return;
    const p = (await c.res.json()) as {
      totals: Totals;
      previous: Totals | null;
      series: (Totals & { previous: Totals | null })[];
      spend: Spend | null;
      profit: unknown;
    };
    p.profit = { margin: null, known: false };
    for (const t of [p.totals, p.previous, ...p.series, ...p.series.map((d) => d.previous)]) if (t) t.made = 0;
    if (p.spend) p.spend = { ...p.spend, made: null, campaigns: p.spend.campaigns.map((x) => ({ ...x, made: null })) };
    c.res = c.json(p);
  });
  // What the ads cost is taken out here, whatever the page would do with it.
  app.use("/:token/performance", async (c, next) => {
    await next();
    if (c.get("spend") || c.res.status !== 200) return;
    const p = (await c.res.json()) as {
      totals: { spend: number };
      previous: { spend: number } | null;
      series: { spend: number; previous: { spend: number } | null }[];
      spend: unknown;
    };
    p.spend = null;
    for (const t of [p.totals, p.previous, ...p.series, ...p.series.map((d) => d.previous)]) if (t) t.spend = 0;
    c.res = c.json(p);
  });
  if (deps.remember) {
    const { answers } = remember(deps.remember, async () => "");
    for (const page of ["performance", "breakdown", "returning", "heard", "helped", "worth", "times"])
      app.use(`/:token/${page}`, answers);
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
