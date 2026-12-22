import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { happened, iso, known, paidIn, person, QUALIFIED, visits, WON, type Window } from "./insights.js";

// Mailboxes anyone can open say nothing about where someone works.
const FREE = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|mail|zoho|fastmail|hey|yandex|qq|163|126|naver|tutanota)\.|^example\.(com|org|net)$/;
const MOST = 200;

export type Company = {
  key: string;
  name: string;
  domain: string | null;
  people: { id: string; name: string | null; email: string | null; lastSeenAt: string | null }[];
  visits: number;
  // Visits a day, oldest first, for its line.
  days: number[];
  lastSeenAt: string | null;
  pages: string[];
  stage: "won" | "qualified" | "lead" | null;
  value: number;
  currency: string | null;
};

const word = (domain: string) => domain.split(".")[0]!.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase());

// B252: known people gathered by the company they work at: their work email's domain, or the
// company they gave.
export async function companies(tx: Tx, w: Window): Promise<{ days: number; companies: Company[] }> {
  const { ws } = w;
  const text = (name: string) => sql`max(case when t.name = ${name} then coalesce(t.value->>'name', t.value#>>'{}') end)`;
  const people = (
    await tx.execute<{ id: string; email: string | null; company: string | null; first: string | null; last: string | null; full: string | null }>(sql`
      select p.id::text as id, (select value from identifiers i where i.workspace_id = p.workspace_id and i.profile_id = p.id and i.type = 'email' order by last_seen desc limit 1) as email,
        coalesce(${text("company")}, ${text("company_name")}, ${text("group.name")}, ${text("organization")}) as company,
        coalesce(${text("first_name")}, ${text("firstName")}) as first, coalesce(${text("last_name")}, ${text("lastName")}) as last, ${text("name")} as full
      from profiles p left join traits t on t.workspace_id = p.workspace_id and t.profile_id = p.id
      where p.workspace_id = ${ws} and p.merged_into is null
        and (exists (select 1 from identifiers i where i.workspace_id = p.workspace_id and i.profile_id = p.id and i.type = 'email')
          or exists (select 1 from traits x where x.workspace_id = p.workspace_id and x.profile_id = p.id and x.name in ('company', 'company_name', 'group.name', 'organization')))
      group by p.id, p.workspace_id`)
  ).rows;

  const seen = new Map((await tx.execute<{ person: string; n: number; last: string; at: number[] }>(sql`with ${visits(ws, w.from, w.to)} select person, count(*)::int as n, max(at) as last, array_agg(floor(extract(epoch from (at - ${iso(w.from)})) / 86400)::int) as at from visits group by 1`)).rows.map((r) => [r.person, r]));
  const opened = new Map<string, { page: string; n: number }[]>();
  for (const r of (
    await tx.execute<{ person: string; page: string; n: number }>(sql`
      select ${person} as person, coalesce(nullif(e.body->'properties'->>'title', ''), nullif(e.body->'context'->'page'->>'title', ''), e.body->'properties'->>'path') as page, count(*)::int as n
      from events e ${known} where e.workspace_id = ${ws} and e.type = 'page' and e.received_at >= ${iso(w.from)} and e.received_at < ${iso(w.to)} and e.profile_id is not null group by 1, 2`)
  ).rows)
    if (r.page) (opened.get(r.person) ?? opened.set(r.person, []).get(r.person)!).push(r);
  const stages = new Map(
    (
      await tx.execute<{ person: string; lead: boolean; qualified: boolean; won: boolean; value: number | null }>(sql`
        with once as (select distinct on (e.event_id) ${person} as person, e.name, e.body, ol_convert(${ws}, case when e.name in (${WON}, 'Order Completed') and e.body->'properties'->>'value' ~ '^[0-9]{1,15}([.][0-9]+)?$' then (e.body->'properties'->>'value')::numeric end, ${paidIn(w.money.currency)}, ${w.money.currency}, (${happened} at time zone 'UTC')::date) as value from events e join sources s on s.id = e.source_id ${known} where e.workspace_id = ${ws} and e.name in ('Lead Created', ${QUALIFIED[0]}, ${QUALIFIED[1]}, ${WON}, 'Order Completed') order by e.event_id, e.id)
        select person, bool_or(name = 'Lead Created') as lead, bool_or(name in (${QUALIFIED[0]}, ${QUALIFIED[1]})) as qualified, bool_or(name in (${WON}, 'Order Completed')) as won,
          sum(value)::float8 as value
        from once where person is not null group by 1`)
    ).rows.map((r) => [r.person, r]),
  );

  const domainOf = (email: string | null) => {
    const d = email?.split("@")[1]?.toLowerCase();
    return d && !FREE.test(d) ? d : null;
  };
  // Someone with a private mailbox who named the company joins the colleagues who used its own.
  const byName = new Map<string, string>();
  for (const p of people) if (p.company && domainOf(p.email)) byName.set(p.company.trim().toLowerCase(), domainOf(p.email)!);
  const out = new Map<string, Company & { tally: Map<string, number> }>();
  const RANK = { lead: 1, qualified: 2, won: 3 };
  for (const p of people) {
    const domain = domainOf(p.email) ?? byName.get(p.company?.trim().toLowerCase() ?? "") ?? null;
    const key = domain ?? p.company?.trim().toLowerCase();
    if (!key) continue;
    const c = out.get(key) ?? out.set(key, { key, name: p.company ?? word(domain!), domain, people: [], visits: 0, days: Array(w.days).fill(0), lastSeenAt: null, pages: [], stage: null, value: 0, currency: w.money.currency, tally: new Map() }).get(key)!;
    if (p.company) c.name = p.company;
    const v = seen.get(p.id);
    const last = v ? new Date(v.last).toISOString() : null;
    c.people.push({ id: p.id, name: p.full ?? ([p.first, p.last].filter(Boolean).join(" ") || null), email: p.email, lastSeenAt: last });
    if (v) {
      c.visits += v.n;
      for (const d of v.at) if (d >= 0 && d < w.days) c.days[d]! += 1;
      if (!c.lastSeenAt || last! > c.lastSeenAt) c.lastSeenAt = last;
    }
    for (const o of opened.get(p.id) ?? []) c.tally.set(o.page, (c.tally.get(o.page) ?? 0) + o.n);
    const s = stages.get(p.id);
    const stage = s?.won ? "won" : s?.qualified ? "qualified" : s?.lead ? "lead" : null;
    if (stage && (!c.stage || RANK[stage] > RANK[c.stage])) c.stage = stage;
    c.value += s?.value ?? 0;
  }
  const list = [...out.values()]
    .filter((c) => c.visits || c.stage)
    .sort((a, b) => (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "") || b.visits - a.visits)
    .slice(0, MOST)
    .map(({ tally, ...c }) => ({
      ...c,
      people: c.people.sort((a, b) => (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "")),
      pages: [...tally].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([page]) => page),
    }));
  return { days: w.days, companies: list };
}
