import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { encryptSecrets, hint } from "@fluxwren/config";
import { alertRules, alerts, sources } from "@fluxwren/db";
import { chatOf } from "@fluxwren/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { ApiError, need, type ApiDeps, type Env } from "./context.js";

const rule = z
  .object({
    name: z.string().trim().min(1).max(100),
    // silence: nothing has come from a source for the window (B189).
    kind: z.enum(["dead", "volume", "silence"]),
    // * is every tool.
    destination: z.string().optional(),
    source: z.string().optional(),
    event: z.string().optional(),
    window: z.string().regex(/^\d+(m|h|d)$/, "a window such as 15m, 1h or 1d"),
    // A silence rule has none.
    threshold: z.number().int().min(0).optional(),
    direction: z.enum(["above", "below"]).default("above"),
    emails: z.array(z.email()).default([]),
    // Slack's or Discord's. Write only. Leave out to keep the saved one, null to remove it.
    slackWebhook: z.url().startsWith("https://").nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .refine((r) => (r.kind === "dead" ? !!r.destination : r.kind === "silence" ? !!r.source : !!r.event), { message: "a dead rule names a destination, a volume rule an event, a silence rule a source" })
  .refine((r) => r.kind === "silence" || r.threshold !== undefined, { message: "a dead or volume rule needs a threshold", path: ["threshold"] });

const shown = { id: alertRules.id, name: alertRules.name, kind: alertRules.kind, destination: alertRules.destination, source: alertRules.source, event: alertRules.event, window: alertRules.window, threshold: alertRules.threshold, direction: alertRules.direction, emails: alertRules.emails, slackHint: alertRules.slackHint, chat: alertRules.chat, enabled: alertRules.enabled };

// B131
export function alertRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  w.get("/alerts", async (c) => {
    const ws = c.get("member").workspaceId;
    // Every open alert (one per rule at most), however old, then the latest closed ones.
    const [rules, open, closed] = await c.get("ws")((tx) =>
      Promise.all([
        tx.select(shown).from(alertRules).where(eq(alertRules.workspaceId, ws)),
        tx.select().from(alerts).where(and(eq(alerts.workspaceId, ws), isNull(alerts.closedAt))).orderBy(desc(alerts.openedAt)),
        tx.select().from(alerts).where(and(eq(alerts.workspaceId, ws), isNotNull(alerts.closedAt))).orderBy(desc(alerts.openedAt)).limit(50),
      ]),
    );
    return c.json({ rules, alerts: [...open, ...closed] });
  });

  const save = (id?: string) => async (c: Context<Env>) => {
    const m = c.get("member");
    need(m, "edit");
    const { slackWebhook, ...b } = await body(c.req.raw, rule);
    const slack = slackWebhook === undefined ? {} : slackWebhook === null ? { slack: null, slackHint: null, chat: null } : { slack: encryptSecrets(deps.secretKey, { url: slackWebhook }), slackHint: hint(slackWebhook), chat: chatOf(slackWebhook) };
    const values = { ...b, threshold: b.threshold ?? 0, destination: b.destination ?? null, source: b.source ?? null, event: b.event ?? null, ...slack };
    const [saved] = await c.get("ws")(async (tx) => {
      // A silence rule naming no source would never fire.
      if (b.source && !(await tx.select({ id: sources.id }).from(sources).where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, b.source)))).length) throw new ApiError(400, `no source named ${b.source}`);
      const r = id
        ? await tx.update(alertRules).set(values).where(and(eq(alertRules.workspaceId, m.workspaceId), eq(alertRules.id, id))).returning(shown)
        : await tx.insert(alertRules).values({ ...values, workspaceId: m.workspaceId, createdAt: deps.now() }).returning(shown);
      if (r[0]) await audit(tx, m.workspaceId, c.get("actor"), deps.now(), id ? "alert.update" : "alert.create", b.name);
      return r;
    });
    if (!saved) throw new ApiError(404, "no such alert rule");
    return c.json({ rule: saved }, id ? 200 : 201);
  };
  w.post("/alert-rules", save());
  w.put("/alert-rules/:id", (c) => save(c.req.param("id"))(c));
  w.delete("/alert-rules/:id", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    await c.get("ws")(async (tx) => {
      await tx.delete(alertRules).where(and(eq(alertRules.workspaceId, m.workspaceId), eq(alertRules.id, c.req.param("id"))));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "alert.remove", c.req.param("id"));
    });
    return c.body(null, 204);
  });
  return w;
}
