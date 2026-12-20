import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { decryptSecrets } from "@fluxwren/config";
import { parseDuration } from "@fluxwren/destinations";
import { alertRules, alerts, asSystem, deliveries, events, type Db } from "@fluxwren/db";

export type Mailer = (to: string[], subject: string, text: string) => Promise<void>;

export type AlertDeps = { db: Db; now: () => Date; secretKey: Buffer; fetch?: typeof fetch; mail?: Mailer };

// B131: opens an alert when a rule crosses its threshold and notifies once, closes it when it recovers.
export async function checkAlerts(deps: AlertDeps): Promise<void> {
  const now = deps.now();
  const rules = await asSystem(deps.db, (tx) => tx.select().from(alertRules).where(eq(alertRules.enabled, true)));
  for (const rule of rules) {
    const since = new Date(now.getTime() - parseDuration(rule.window));
    const value = await asSystem(deps.db, async (tx) => {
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
    const crossed = rule.direction === "above" ? value > rule.threshold : value < rule.threshold;
    const [open] = await asSystem(deps.db, (tx) => tx.select().from(alerts).where(and(eq(alerts.ruleId, rule.id), isNull(alerts.closedAt))));
    if (!crossed && open) {
      await asSystem(deps.db, (tx) => tx.update(alerts).set({ closedAt: now }).where(eq(alerts.id, open.id)));
    } else if (crossed && !open) {
      const what = rule.kind === "dead" ? `${value} dead deliveries to ${rule.destination}` : `${value} ${rule.event} events`;
      const message = `${rule.name}: ${what} in the last ${rule.window}, ${rule.direction} the threshold of ${rule.threshold}`;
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
    try {
      const { url } = decryptSecrets(deps.secretKey, rule.slack);
      const res = await (deps.fetch ?? fetch)(url!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `Fluxwren alert. ${message}` }), signal: AbortSignal.timeout(10_000) });
      out["slack"] = res.ok ? "sent" : `Slack answered ${res.status}`;
    } catch (err) {
      out["slack"] = `could not post to Slack: ${err instanceof Error ? err.message : String(err)}`;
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
