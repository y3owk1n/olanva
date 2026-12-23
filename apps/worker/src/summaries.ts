import { and, eq, lte, or } from "drizzle-orm";
import { decryptSecrets } from "@olanva/config";
import { asSystem, summaries, type Db } from "@olanva/db";
import {
  nextWeekly,
  postChat,
  summaryDiscord,
  summaryHtml,
  summaryOf,
  summarySlack,
  summaryText,
} from "@olanva/insights";
import type { Mailer } from "./alerts.js";

export type SummaryDeps = {
  db: Db;
  now: () => Date;
  secretKey: Buffer;
  publicUrl: string;
  fetch?: typeof fetch;
  mail?: Mailer;
};

// A worker down past its time sends when it is back, unless the week's news is a day old.
const LATE_MS = 24 * 3_600_000;

// B254: sends each summary that is due or asked for. Returns how many it took.
export async function sendSummaries(deps: SummaryDeps): Promise<number> {
  const now = deps.now();
  const due = or(lte(summaries.nextAt, now), eq(summaries.asked, true));
  const rows = await asSystem(deps.db, (tx) => tx.select().from(summaries).where(due));
  let taken = 0;
  for (const row of rows) {
    const scheduled = row.nextAt <= now;
    // Taken before it is sent, so two workers never both send one. An empty result is on its way.
    const [mine] = await asSystem(deps.db, (tx) =>
      tx
        .update(summaries)
        .set({ asked: false, lastResult: {}, ...(scheduled && { nextAt: nextWeekly(now.getTime(), row) }) })
        .where(
          and(
            eq(summaries.workspaceId, row.workspaceId),
            eq(summaries.nextAt, row.nextAt),
            eq(summaries.asked, row.asked),
          ),
        )
        .returning({ id: summaries.workspaceId }),
    );
    if (!mine) continue;
    taken++;
    const late = !row.asked && now.getTime() - row.nextAt.getTime() > LATE_MS;
    const result = late
      ? { note: "It was not sent, as this server was down when it was due" }
      : await send(deps, row, now);
    await asSystem(deps.db, (tx) =>
      tx
        .update(summaries)
        .set({ lastResult: result, ...(Object.values(result).includes("sent") && { lastSentAt: now }) })
        .where(eq(summaries.workspaceId, row.workspaceId)),
    );
  }
  return taken;
}

async function send(deps: SummaryDeps, row: typeof summaries.$inferSelect, now: Date): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try {
    const s = await asSystem(deps.db, (tx) =>
      summaryOf(tx, row.workspaceId, { now: now.getTime(), tz: row.tz, publicUrl: deps.publicUrl }),
    );
    if (!s.sections.length) return { note: "Nothing happened last week, so nothing was sent" };
    if (row.webhook)
      out["chat"] = await postChat(
        decryptSecrets(deps.secretKey, row.webhook)["url"]!,
        { slack: summarySlack(s), discord: summaryDiscord(s) },
        deps.fetch,
      );
    if (row.emails.length) {
      if (!deps.mail) out["email"] = "email is off. Set OLANVA_SMTP_URL and OLANVA_MAIL_FROM";
      else
        out["email"] = await deps.mail(row.emails, `${s.workspace}, ${s.period}`, summaryText(s), summaryHtml(s)).then(
          () => "sent",
          (err: unknown) => `could not send email: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
  } catch (err) {
    out["error"] = err instanceof Error ? err.message : String(err);
  }
  return out;
}
