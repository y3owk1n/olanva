import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { deriveEventId } from "@olanva/spec";
import { channelOf, type Touch } from "./channels.js";
import { credit } from "./credit.js";
import { gather, iso } from "./facts.js";
import { roomy, type Model, type Window } from "./window.js";

// B339: each lead with what brought it and how it turned out.
export const STATUSES = ["new", "good", "bad", "won"] as const;
export type Status = (typeof STATUSES)[number];
export type Lead = {
  eventId: string;
  at: string;
  person: string | null;
  status: Status;
  crm: boolean;
  value: number | null;
  currency: string | null;
  by: string | null;
  sendAt: string | null;
  told: boolean;
  came: { channel: string; campaign: string | null; site: string | null; page: string | null } | null;
  said: [string, string][];
};

export const LEADS_SHOWN = 50;
// Before the id of someone who allowed none, which is their page's alone. No person is made of it.
export const PASSING = "?";
// What someone here said of it wins over what a CRM did, as they looked at this one.
export async function leadsOf(
  tx: Tx,
  w: Window,
  model: Model,
  q: { status?: Status | undefined; skip: number },
): Promise<{
  counts: Record<Status, number>;
  leads: Lead[];
  more: boolean;
  currency: string | null;
  days: number;
  from: string;
  to: string;
}> {
  const { ws } = w;
  await roomy(tx);
  await gather(tx, ws, ["lead", "qualified", "won"], w.from, w.to, w.money.currency, false);
  await credit(tx, { ...w, kind: "leads" }, model, sql`true`);
  const all = sql`
    -- What a CRM did, and not what a mark here sent.
    crm as (select person, bool_or(kind = 'won') as won, sum(value) filter (where kind = 'won')::float8 as value from ol_sold where kind in ('qualified', 'won') and person is not null and id not in (select sent from lead_marks where workspace_id = ${ws} and sent is not null) group by 1),
    marked as (select * from lead_marks where workspace_id = ${ws}),
    leads as (
      select l.id, l.at, l.person, coalesce(nullif(m.status, 'new'), case when c.won then 'won' when c.person is not null then 'good' end, 'new') as status,
        coalesce(m.status, 'new') = 'new' and c.person is not null as crm, case when m.status = 'won' then m.value when m.status is null or m.status = 'new' then c.value end as value,
        case when m.status = 'won' then m.currency else ${w.money.currency}::text end as currency, m.by, m.send_at, m.sent is not null as told
      from ol_sold l left join marked m on m.event_id = l.id left join crm c on c.person = l.person
      where l.kind = 'lead')`;
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  for (const r of (
    await tx.execute<{ status: Status; n: number }>(
      sql`with ${all} select status, count(*)::int as n from leads group by 1`,
    )
  ).rows)
    counts[r.status] = r.n;
  type Row = Touch & {
    id: string;
    at: string;
    person: string | null;
    status: Status;
    crm: boolean;
    value: number | null;
    currency: string | null;
    by: string | null;
    send_at: string | null;
    told: boolean;
    found: boolean;
    campaign: string | null;
    site: string | null;
    page: string | null;
    props: Record<string, unknown> | null;
  };
  const rows = (
    await tx.execute<Row>(sql`
      with ${all}, page as (select * from leads ${q.status ? sql`where status = ${q.status}` : sql``} order by at desc, id limit ${LEADS_SHOWN + 1} offset ${q.skip})
      select l.*, coalesce(e.found, false) as found, e.source, e.medium, e.campaign, e.click, e.host, e.site, e.page, (select v.body->'properties' from events v where v.workspace_id = ${ws} and v.event_id = l.id and v.received_at >= ${iso(w.from)} limit 1) as props
      from page l left join ol_earned e on e.kind = 'lead' and e.id = l.id order by l.at desc, l.id`)
  ).rows;
  const local = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: w.tz }).format(new Date(at));
  return {
    counts,
    days: w.days,
    from: local(w.from),
    to: local(w.to - 1),
    currency: w.money.currency,
    more: rows.length > LEADS_SHOWN,
    leads: rows.slice(0, LEADS_SHOWN).map((r) => ({
      eventId: r.id,
      at: new Date(r.at).toISOString(),
      person: r.person,
      status: r.status,
      crm: r.crm,
      value: r.value,
      currency: r.value === null ? null : r.currency,
      by: r.by,
      sendAt: r.send_at && new Date(r.send_at).toISOString(),
      told: r.told,
      came: r.found ? { channel: channelOf(r), campaign: r.campaign, site: r.site, page: r.page } : null,
      // What the form said, short enough to read in a row.
      said: Object.entries(r.props ?? {})
        .flatMap(([k, v]): [string, string][] =>
          (typeof v === "string" && v.trim()) || typeof v === "number" ? [[k, String(v).slice(0, 200)]] : [],
        )
        .slice(0, 6),
    })),
  };
}

// The event that tells of a mark. A new amount is another event, as the first can't be changed.
export function markEvent(
  ws: string,
  source: string,
  lead: string,
  b: { status: string; value: number | null; currency: string | null },
) {
  const event = b.status === "won" ? "Deal Won" : "Lead Qualified";
  const dedupKey = `lead:${lead}:${b.status}${b.value === null ? "" : `:${b.value}${b.currency}`}`;
  return { event, dedupKey, id: deriveEventId(ws, event, `${source}:${dedupKey}`) };
}
