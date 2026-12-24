import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { decryptSecrets } from "@olanva/config";
import { parseDuration } from "@olanva/plugin-kit";
import { connectors } from "@olanva/catalogue";
import { alertRules, alerts, asSystem, deliveries, events, sources, sourceState, type Db } from "@olanva/db";
import { falls, nextDaily, postChat, short, wasted } from "@olanva/insights";

export type Mailer = (to: string[], subject: string, text: string, html?: string) => Promise<void>;

export type AlertDeps = {
  db: Db;
  now: () => Date;
  secretKey: Buffer;
  fetch?: typeof fetch;
  mail?: Mailer;
  publicUrl?: string;
};

const UNIT: Record<string, [ms: number, word: string]> = {
  m: [60_000, "minute"],
  h: [3_600_000, "hour"],
  d: [86_400_000, "day"],
};
// A window as people say it: the last hour, the last 7 days. 24h is a day.
export function lately(window: string): string {
  const n = Number(window.slice(0, -1)) * UNIT[window.at(-1)!]![0];
  const [ms, word] = [UNIT["d"]!, UNIT["h"]!, UNIT["m"]!].find(([size]) => n % size === 0)!;
  return n === ms ? `the last ${word}` : `the last ${n / ms} ${word}s`;
}

// B131: opens an alert when a rule crosses its threshold and notifies once, closes it when it recovers.
export async function checkAlerts(deps: AlertDeps): Promise<void> {
  const now = deps.now();
  const rules = await asSystem(deps.db, (tx) => tx.select().from(alertRules).where(eq(alertRules.enabled, true)));
  for (const rule of rules)
    try {
      await checkRule(deps, rule, now);
    } catch (err) {
      // The others are still looked at.
      process.stderr.write(
        `an alert of ${rule.workspaceId} could not be checked: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
      );
    }
}

type Rule = typeof alertRules.$inferSelect;
async function checkRule(deps: AlertDeps, rule: Rule, now: Date): Promise<void> {
  if (rule.kind === "drop" || rule.kind === "waste" || rule.kind === "goal") {
    return checkNumbers(deps, rule, now);
  }
  const since = new Date(now.getTime() - parseDuration(rule.window));
  // A pull source works when a read succeeds, whether or not anything changed in the app.
  let pulled = false;
  // The tools that failed, when a rule watches them all.
  let to = [rule.destination ?? ""];
  const value = await asSystem(deps.db, async (tx) => {
    // A silence rule's value is 1 while its source has worked within the window, else 0.
    if (rule.kind === "silence") {
      const [s] = await tx
        .select({ id: sources.id, module: sources.module, resumedAt: sources.resumedAt })
        .from(sources)
        .where(
          and(
            eq(sources.workspaceId, rule.workspaceId),
            eq(sources.name, rule.source ?? ""),
            isNull(sources.removedAt),
            isNull(sources.pausedAt),
          ),
        );
      // Quiet while it was paused is not news, so it gets a whole window after (B345).
      if (!s || (s.resumedAt && s.resumedAt >= since)) return 1;
      pulled = ["pull", "costs"].includes(connectors[s.module ?? ""]?.kind ?? "");
      const [ok] = await tx
        .select({ at: sourceState.lastOkAt })
        .from(sourceState)
        .where(and(eq(sourceState.sourceId, s.id), gte(sourceState.lastOkAt, since)));
      const [ev] = ok
        ? [ok]
        : await tx
            .select({ at: events.receivedAt })
            .from(events)
            .where(
              and(eq(events.workspaceId, rule.workspaceId), eq(events.sourceId, s.id), gte(events.receivedAt, since)),
            )
            .limit(1);
      return ev ? 1 : 0;
    }
    if (rule.kind === "dead") {
      const failed = await tx
        .select({ destination: deliveries.destination, n: sql<number>`count(*)::int` })
        .from(deliveries)
        .where(
          and(
            eq(deliveries.workspaceId, rule.workspaceId),
            rule.destination === "*" ? undefined : eq(deliveries.destination, rule.destination ?? ""),
            eq(deliveries.status, "dead"),
            gte(deliveries.updatedAt, since),
          ),
        )
        .groupBy(deliveries.destination)
        .orderBy(deliveries.destination);
      if (failed.length) to = failed.map((f) => f.destination);
      return failed.reduce((n, f) => n + f.n, 0);
    }
    // The site's copy and the server's are one event.
    const [r] = await tx
      .select({ n: sql<number>`count(distinct ${events.eventId})::int` })
      .from(events)
      .where(
        and(eq(events.workspaceId, rule.workspaceId), eq(events.name, rule.event ?? ""), gte(events.receivedAt, since)),
      );
    return r?.n ?? 0;
  });
  const crossed =
    rule.kind === "silence"
      ? value === 0
      : rule.direction === "above"
        ? value > rule.threshold
        : value < rule.threshold;
  const [open] = await asSystem(deps.db, (tx) =>
    tx
      .select()
      .from(alerts)
      .where(and(eq(alerts.ruleId, rule.id), isNull(alerts.closedAt))),
  );
  if (!crossed && open) {
    await asSystem(deps.db, (tx) => tx.update(alerts).set({ closedAt: now }).where(eq(alerts.id, open.id)));
  } else if (crossed && !open) {
    const during = lately(rule.window);
    const message =
      rule.kind === "silence"
        ? pulled
          ? `${rule.source} hasn't been read in ${during}`
          : `Nothing has come from ${rule.source} in ${during}`
        : rule.kind === "dead"
          ? `${value} ${value === 1 ? "event" : "events"} didn't reach ${to.join(", ")} in ${during}`
          : value === 0
            ? `No ${rule.event} in ${during}`
            : `${rule.direction === "below" ? "Only " : ""}${value} ${rule.event} in ${during}, ${rule.direction === "below" ? "fewer" : "more"} than ${rule.threshold}`;
    const [a] = await asSystem(deps.db, (tx) =>
      tx
        .insert(alerts)
        .values({ workspaceId: rule.workspaceId, ruleId: rule.id, openedAt: now, value, message })
        .onConflictDoNothing()
        .returning(),
    );
    if (a) await tell(deps, rule, a.id, message);
  }
}

// B334: what the numbers say, once a day in the morning where the business is, and once at the start. One
// alert for all it finds. Something new among them is told, as the first is not all there is.
const MORNING = 7;
async function checkNumbers(deps: AlertDeps, rule: Rule, now: Date): Promise<void> {
  if (rule.nextAt && rule.nextAt > now) return;
  const tz = rule.tz ?? "UTC";
  // Taken before it is worked out, so two workers never both do.
  const [mine] = await asSystem(deps.db, (tx) =>
    tx
      .update(alertRules)
      .set({ nextAt: nextDaily(now.getTime(), MORNING, tz) })
      .where(
        and(eq(alertRules.id, rule.id), rule.nextAt ? eq(alertRules.nextAt, rule.nextAt) : isNull(alertRules.nextAt)),
      )
      .returning({ id: alertRules.id }),
  );
  if (!mine) return;
  const news = await asSystem(deps.db, (tx) =>
    rule.kind === "drop"
      ? falls(tx, rule.workspaceId, now.getTime(), tz, rule.threshold)
      : rule.kind === "waste"
        ? wasted(tx, rule.workspaceId, now.getTime(), tz, rule.threshold, rule.currency)
        : short(tx, rule.workspaceId, now.getTime()),
  );
  const [open] = await asSystem(deps.db, (tx) =>
    tx
      .select()
      .from(alerts)
      .where(and(eq(alerts.ruleId, rule.id), isNull(alerts.closedAt))),
  );
  const fresh = news.filter((n) => !open?.about.includes(n.id));
  if (open && (!news.length || fresh.length))
    await asSystem(deps.db, (tx) => tx.update(alerts).set({ closedAt: now }).where(eq(alerts.id, open.id)));
  if (!fresh.length) return;
  const message =
    news
      .slice(0, 5)
      .map((n) => n.text)
      .join(". ") + (news.length > 5 ? `. And ${news.length - 5} more` : "");
  const [a] = await asSystem(deps.db, (tx) =>
    tx
      .insert(alerts)
      .values({
        workspaceId: rule.workspaceId,
        ruleId: rule.id,
        openedAt: now,
        value: news.length,
        message,
        about: news.map((n) => n.id),
      })
      .onConflictDoNothing()
      .returning(),
  );
  if (a) await tell(deps, rule, a.id, message, "performance");
}

async function tell(deps: AlertDeps, rule: Rule, id: typeof alerts.$inferSelect.id, message: string, page?: string) {
  // With no transaction open, as Slack or a mail server can take its time.
  const notified = await notify(deps, rule, message, page);
  await asSystem(deps.db, (tx) => tx.update(alerts).set({ notified }).where(eq(alerts.id, id)));
}

async function notify(deps: AlertDeps, rule: Rule, message: string, page = "health"): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const look = deps.publicUrl ? ` ${deps.publicUrl}/w/${rule.workspaceId}/${page}` : "";
  if (rule.slack) {
    const text = `Olanva alert. ${message}.${look}`;
    // Mentions are off in Discord, so an event's name can't ping a channel.
    const to = rule.chat ?? "slack";
    try {
      out[to] = await postChat(
        decryptSecrets(deps.secretKey, rule.slack)["url"]!,
        { slack: { text }, discord: { content: text, allowed_mentions: { parse: [] } } },
        deps.fetch,
      );
    } catch (err) {
      out[to] = `could not read the saved webhook: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  if (rule.emails.length) {
    if (!deps.mail) out["email"] = "email is off. Set OLANVA_SMTP_URL and OLANVA_MAIL_FROM";
    else {
      try {
        await deps.mail(rule.emails, `Olanva alert: ${message}`, `${message}.${look}`);
        out["email"] = "sent";
      } catch (err) {
        out["email"] = `could not send email: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }
  return out;
}
