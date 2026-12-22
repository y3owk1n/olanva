import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { decryptSecrets } from "@fluxwren/config";
import { parseDuration } from "@fluxwren/destinations";
import { alertRules, alerts, asSystem, deliveries, events, sources, sourceState, type Db } from "@fluxwren/db";
import { postChat } from "@fluxwren/insights";
import { connectors } from "@fluxwren/sources";

export type Mailer = (to: string[], subject: string, text: string, html?: string) => Promise<void>;

export type AlertDeps = { db: Db; now: () => Date; secretKey: Buffer; fetch?: typeof fetch; mail?: Mailer };

// B131: opens an alert when a rule crosses its threshold and notifies once, closes it when it recovers.
export async function checkAlerts(deps: AlertDeps): Promise<void> {
  const now = deps.now();
  const rules = await asSystem(deps.db, (tx) => tx.select().from(alertRules).where(eq(alertRules.enabled, true)));
  for (const rule of rules) {
    const since = new Date(now.getTime() - parseDuration(rule.window));
    // A pull source works when a read succeeds, whether or not anything changed in the app.
    let pulled = false;
    const value = await asSystem(deps.db, async (tx) => {
      // A silence rule's value is 1 while its source has worked within the window, else 0.
      if (rule.kind === "silence") {
        const [s] = await tx.select({ id: sources.id, module: sources.module }).from(sources).where(and(eq(sources.workspaceId, rule.workspaceId), eq(sources.name, rule.source ?? "")));
        if (!s) return 1;
        pulled = ["pull", "costs"].includes(connectors[s.module ?? ""]?.kind ?? "");
        const [ok] = await tx.select({ at: sourceState.lastOkAt }).from(sourceState).where(and(eq(sourceState.sourceId, s.id), gte(sourceState.lastOkAt, since)));
        const [ev] = ok ? [ok] : await tx.select({ at: events.receivedAt }).from(events).where(and(eq(events.workspaceId, rule.workspaceId), eq(events.sourceId, s.id), gte(events.receivedAt, since))).limit(1);
        return ev ? 1 : 0;
      }
      const [r] =
        rule.kind === "dead"
          ? await tx
              .select({ n: sql<number>`count(*)::int` })
              .from(deliveries)
              .where(and(eq(deliveries.workspaceId, rule.workspaceId), eq(deliveries.destination, rule.destination ?? ""), eq(deliveries.status, "dead"), gte(deliveries.updatedAt, since)))
          : await tx
              .select({ n: sql<number>`count(*)::int` })
              .from(events)
              .where(and(eq(events.workspaceId, rule.workspaceId), eq(events.name, rule.event ?? ""), gte(events.receivedAt, since)));
      return r?.n ?? 0;
    });
    const crossed = rule.kind === "silence" ? value === 0 : rule.direction === "above" ? value > rule.threshold : value < rule.threshold;
    const [open] = await asSystem(deps.db, (tx) => tx.select().from(alerts).where(and(eq(alerts.ruleId, rule.id), isNull(alerts.closedAt))));
    if (!crossed && open) {
      await asSystem(deps.db, (tx) => tx.update(alerts).set({ closedAt: now }).where(eq(alerts.id, open.id)));
    } else if (crossed && !open) {
      const what = rule.kind === "dead" ? `${value} dead deliveries to ${rule.destination}` : `${value} ${rule.event} events`;
      const message =
        rule.kind === "silence"
          ? pulled
            ? `${rule.name}: ${rule.source} has not been read in the last ${rule.window}`
            : `${rule.name}: nothing has come from ${rule.source} in the last ${rule.window}`
          : `${rule.name}: ${what} in the last ${rule.window}, ${rule.direction} the threshold of ${rule.threshold}`;
      const [a] = await asSystem(deps.db, (tx) =>
        tx.insert(alerts).values({ workspaceId: rule.workspaceId, ruleId: rule.id, openedAt: now, value, message }).onConflictDoNothing().returning(),
      );
      if (a) await asSystem(deps.db, async (tx) => tx.update(alerts).set({ notified: await notify(deps, rule, message) }).where(eq(alerts.id, a.id)));
    }
  }
}

async function notify(deps: AlertDeps, rule: typeof alertRules.$inferSelect, message: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (rule.slack) {
    const text = `Fluxwren alert. ${message}`;
    // Mentions are off in Discord, so an event's name can't ping a channel.
    const to = rule.chat ?? "slack";
    try {
      out[to] = await postChat(decryptSecrets(deps.secretKey, rule.slack)["url"]!, { slack: { text }, discord: { content: text, allowed_mentions: { parse: [] } } }, deps.fetch);
    } catch (err) {
      out[to] = `could not read the saved webhook: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  if (rule.emails.length) {
    if (!deps.mail) out["email"] = "email is off. Set FW_SMTP_URL and FW_MAIL_FROM";
    else {
      try {
        await deps.mail(rule.emails, `Fluxwren alert: ${rule.name}`, message);
        out["email"] = "sent";
      } catch (err) {
        out["email"] = `could not send email: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }
  return out;
}
