// Which days a report is of, and what it is narrowed to.
import { type Tx, workspaces } from "@olanva/db";
import { eq, sql } from "drizzle-orm";
import { type Reporting, reportingCurrency } from "./currency.js";
import { DAY, iso } from "./facts.js";

// The day it is somewhere, and the day some days before one. A day there can have 23 or 25 hours, so days are
// counted by the calendar and never by hours.
export const dayOf = (at: number, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at));
export const daysBefore = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10);

// Room to count everyone in memory. Postgres' own 4 MB sends a busy shop's to disk.
export async function roomy(tx: Tx): Promise<void> {
  await tx.execute(sql`set local work_mem = '128MB'`);
}

// kind is the side shown. A workspace that sells both ways has two, and also is one it gets
// events for but does not show (B251).
export type Model = "last" | "first";

export type Window = {
  ws: string;
  conversion: string;
  kind: "shop" | "leads";
  money: Reporting;
  views: ("shop" | "leads")[];
  also: "shop" | "leads" | null;
  tz: string;
  days: number;
  from: number;
  to: number;
  only?: Only | undefined;
  against?: "year";
};

// B318: only the visits, and what they brought, that came by one channel, began on one page and so on.
// An empty value is the ones that don't say.
export const FACTS = ["channel", "campaign", "content", "term", "site", "page", "country", "device", "host"] as const;

export type Fact = (typeof FACTS)[number];

export type Only = Partial<Record<Fact, string>>;

// view is the side asked for, taken only when the workspace has it.
export async function windowOf(
  tx: Tx,
  ws: string,
  q: {
    days: number;
    tz: string;
    view?: string | undefined;
    between?: { from: string; to: string } | undefined;
    only?: Only | undefined;
    against?: "year" | undefined;
  },
  now: number,
): Promise<Window> {
  const { tz, between } = q;
  // B319: whole days where the viewer is, the last one up to now when it is today.
  const [span] = between
    ? (
        await tx.execute<{ from: string; to: string; days: number }>(
          sql`select (${between.from}::date::timestamp at time zone ${tz}) as from, ((${between.to}::date + 1)::timestamp at time zone ${tz}) as to, (${between.to}::date - ${between.from}::date + 1)::int as days`,
        )
      ).rows
    : [];
  const days = span?.days ?? q.days;
  const [w] = await tx.select({ kind: workspaces.kind }).from(workspaces).where(eq(workspaces.id, ws));
  // From the start of the first day where the viewer is, so each bar is a whole day.
  const [start] = (
    await tx.execute<{ at: string }>(
      sql`select ((date_trunc('day', ${iso(now)} at time zone ${tz}) - make_interval(days => ${days - 1})) at time zone ${tz}) as at`,
    )
  ).rows;
  const views: Window["views"] = w!.kind === "both" ? ["shop", "leads"] : [w!.kind];
  const kind = views.find((v) => v === q.view) ?? views[0]!;
  const hidden = w!.kind === "both" ? null : w!.kind === "shop" ? "leads" : "shop";
  const [seen] = hidden
    ? (
        await tx.execute(
          sql`select 1 from events where workspace_id = ${ws} and name in (${hidden === "leads" ? sql`'Lead Created', 'Deal Won'` : sql`'Order Completed'`}) and received_at > ${iso(now - 30 * DAY)} limit 1`,
        )
      ).rows
    : [];
  return {
    ws,
    tz,
    days,
    kind,
    money: await reportingCurrency(tx, ws),
    views,
    also: seen ? hidden : null,
    conversion: kind === "leads" ? "Lead Created" : "Order Completed",
    from: new Date(span?.from ?? start!.at).getTime(),
    to: span ? Math.min(now, new Date(span.to).getTime()) : now,
    ...(q.only && Object.keys(q.only).length && { only: q.only }),
    ...(q.against && { against: q.against }),
  };
}
