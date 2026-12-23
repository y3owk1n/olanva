import type { WeeklySummary } from "@olanva/api-types";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { encryptSecrets, hint } from "@olanva/config";
import { summaries } from "@olanva/db";
import { chatOf, nextWeekly, summaryOf } from "@olanva/insights";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";
import { timeZone } from "./insights.js";

const shown = {
  emails: summaries.emails,
  webhookHint: summaries.webhookHint,
  chat: summaries.chat,
  day: summaries.day,
  hour: summaries.hour,
  tz: summaries.tz,
  nextAt: summaries.nextAt,
  asked: summaries.asked,
  lastSentAt: summaries.lastSentAt,
  lastResult: summaries.lastResult,
};

// B254: a workspace's weekly summary, and what it would say now.
export function summaryRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/summary", async (c) => {
    const ws = c.get("member").workspaceId;
    const tz = timeZone(c.req.query("tz") ?? "UTC");
    return c.json(
      answer<WeeklySummary>(
        await c.get("ws")(async (tx) => {
          const [row] = await tx.select(shown).from(summaries).where(eq(summaries.workspaceId, ws));
          return {
            summary: row ?? null,
            preview: await summaryOf(tx, ws, {
              now: deps.now().getTime(),
              tz: row?.tz ?? tz,
              publicUrl: deps.publicUrl,
            }),
          };
        }),
      ),
    );
  });
  w.put("/summary", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({
        emails: z.array(z.email()).max(20).default([]),
        // Write only. Leave out to keep the saved one, null to remove it.
        webhook: z.url().startsWith("https://").nullable().optional(),
        day: z.number().int().min(1).max(7),
        hour: z.number().int().min(0).max(23),
        tz: z.string(),
      }),
    );
    const { webhook, ...rest } = { ...b, tz: timeZone(b.tz) };
    const sealed =
      webhook === undefined
        ? {}
        : webhook === null
          ? { webhook: null, webhookHint: null, chat: null }
          : {
              webhook: encryptSecrets(deps.secretKey, { url: webhook }),
              webhookHint: hint(webhook),
              chat: chatOf(webhook),
            };
    const values = { ...rest, ...sealed, nextAt: nextWeekly(deps.now().getTime(), rest) };
    const [row] = await c.get("ws")(async (tx) => {
      const [was] = await tx
        .select({ webhook: summaries.webhook })
        .from(summaries)
        .where(eq(summaries.workspaceId, m.workspaceId));
      if (!b.emails.length && !(webhook === undefined ? was?.webhook : webhook))
        throw new ApiError(400, "Say where it goes: an email, or a Slack or Discord channel");
      const saved = await tx
        .insert(summaries)
        .values({ workspaceId: m.workspaceId, ...values })
        .onConflictDoUpdate({ target: summaries.workspaceId, set: values })
        .returning(shown);
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "summary.set", null, {
        emails: b.emails.length,
        day: b.day,
        hour: b.hour,
      });
      return saved;
    });
    return c.json({ summary: row });
  });
  // The worker sends it within seconds, and says how it went on the row.
  w.post("/summary/send", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const [row] = await c.get("ws")((tx) =>
      tx
        .update(summaries)
        .set({ asked: true, lastResult: null })
        .where(eq(summaries.workspaceId, m.workspaceId))
        .returning(shown),
    );
    if (!row) throw new ApiError(404, "no weekly summary is set up");
    return c.json({ summary: row }, 202);
  });
  w.delete("/summary", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    await c.get("ws")(async (tx) => {
      await tx.delete(summaries).where(eq(summaries.workspaceId, m.workspaceId));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "summary.remove", null);
    });
    return c.body(null, 204);
  });
  return w;
}
