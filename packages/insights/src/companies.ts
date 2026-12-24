import { sql } from "drizzle-orm";
import type { Tx } from "@olanva/db";
import { gather, iso } from "./facts.js";
import { roomy, type Window } from "./window.js";

// Mailboxes anyone can open say nothing about where someone works.
const FREE =
  "^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|web|mail|zoho|fastmail|hey|yandex|qq|163|126|naver|tutanota)[.]|^example[.](com|org|net)$";
const MOST = 200;
// People named when a company is opened, and in the list of them all. The rest are only counted.
const NAMED = 50;
const LISTED = 5;

export type Colleague = { id: string; name: string | null; email: string | null; lastSeenAt: string | null };
export type Company = {
  key: string;
  name: string;
  domain: string | null;
  // How many people are known there, and the ones here most lately.
  known: number;
  people: Colleague[];
  visits: number;
  // Visits a day, oldest first, for its line.
  days: number[];
  lastSeenAt: string | null;
  pages: string[];
  stage: "won" | "qualified" | "lead" | null;
  value: number;
  currency: string | null;
};

const STAGES = [null, "lead", "qualified", "won"] as const;
type Stage = NonNullable<Company["stage"]>;
export type Companies = {
  days: number;
  // How many were found, how many of those got to each stage, and how many are at the one asked for.
  found: number;
  stages: Record<Stage, number>;
  total: number;
  companies: Company[];
};

const word = (domain: string) =>
  domain
    .split(".")[0]!
    .replace(/[-_]/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
const time = (at: string | null) => (at ? new Date(at).toISOString() : null);

// Everyone known, with their company, as ol_staff. Someone with a private mailbox who named the company joins
// the colleagues who used its own.
async function gatherStaff(tx: Tx, ws: string): Promise<void> {
  await tx.execute(sql`drop table if exists pg_temp.ol_staff`);
  await tx.execute(sql`create temp table ol_staff on commit drop as
    with mail as (select distinct on (profile_id) profile_id, value as email from identifiers where workspace_id = ${ws} and type = 'email' order by profile_id, last_seen desc),
    gave as (
      select profile_id, nullif(btrim((array_agg(coalesce(value->>'name', value#>>'{}') order by array_position(array['company', 'company_name', 'group.name', 'organization'], name)))[1]), '') as company
      from traits where workspace_id = ${ws} and name in ('company', 'company_name', 'group.name', 'organization') group by 1
    ),
    staff as (select profile_id, email, company, case when lower(split_part(email, '@', 2)) !~ ${FREE} then nullif(lower(split_part(email, '@', 2)), '') end as domain from mail full join gave using (profile_id)),
    named as (select lower(company) as company, max(domain) as domain from staff where company is not null and domain is not null group by 1)
    select p.id, p.id::text as person, s.email, s.company, coalesce(s.domain, n.domain) as domain, coalesce(s.domain, n.domain, lower(s.company)) as key
    from staff s join profiles p on p.workspace_id = ${ws} and p.id = s.profile_id and p.merged_into is null left join named n on n.company = lower(s.company)
    where coalesce(s.domain, lower(s.company)) is not null`);
  await tx.execute(sql`analyze ol_staff`);
}

// The first of these that someone has, out of their rows in traits t.
const detail = (...names: string[]) =>
  sql`coalesce(${sql.join(
    names.map((n) => sql`max(case when t.name = ${n} then t.value#>>'{}' end)`),
    sql`, `,
  )})`;

// Who is in ol_named, the first most of each company.
async function named(tx: Tx, ws: string, most: number): Promise<(Colleague & { key: string })[]> {
  const { rows } = await tx.execute<{
    key: string;
    id: string;
    email: string | null;
    last: string | null;
    full: string | null;
    given: string | null;
    family: string | null;
  }>(sql`
    select n.key, n.id::text as id, n.email, n.last, ${detail("name")} as full, ${detail("first_name", "firstName")} as given, ${detail("last_name", "lastName")} as family
    from ol_named n left join traits t on t.workspace_id = ${ws} and t.profile_id = n.id and t.name in ('name', 'first_name', 'firstName', 'last_name', 'lastName')
    where n.nth <= ${most} group by n.key, n.id, n.email, n.last, n.nth order by n.key, n.nth`);
  return rows.map((p) => ({
    key: p.key,
    id: p.id,
    name: p.full ?? ([p.given, p.family].filter(Boolean).join(" ") || null),
    email: p.email,
    lastSeenAt: time(p.last),
  }));
}

// B252: the people at one company, by who was here last.
export async function colleagues(tx: Tx, w: Window, key: string): Promise<Colleague[]> {
  const { ws } = w;
  await roomy(tx);
  await gatherStaff(tx, ws);
  await tx.execute(sql`drop table if exists pg_temp.ol_named`);
  await tx.execute(sql`create temp table ol_named on commit drop as
    select s.id, s.key, s.email, h.last, row_number() over (order by h.last desc nulls last, s.id) as nth
    from ol_staff s left join lateral (select greatest(max(at), ${iso(w.from)}) as last from visits where workspace_id = ${ws} and person = s.person and until >= ${iso(w.from)} and at < ${iso(w.to)} having count(*) > 0) h on true
    where s.key = ${key} order by nth limit ${NAMED}`);
  return (await named(tx, ws, NAMED)).map(({ key: _, ...p }) => p);
}

// B252: known people gathered by the company they work at: their work email's domain, or the
// company they gave. The ones here most lately are listed. find looks through them all, by company, name or
// email, and stage keeps those that got that far and no further.
export async function companies(tx: Tx, w: Window, find = "", stage?: string): Promise<Companies> {
  const { ws } = w;
  await roomy(tx);
  await gather(tx, ws, ["order", "lead", "qualified", "won"], 0, w.to, w.money.currency, false);
  await gatherStaff(tx, ws);
  const like = `%${find
    .trim()
    .toLowerCase()
    .replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const found = find.trim()
    ? sql`and c.key in (select key from ol_staff s where lower(concat_ws(' ', s.key, s.company, s.email, translate(split_part(s.key, '.', 1), '-_', '  '))) like ${like}
        or s.id in (select profile_id from traits t where workspace_id = ${ws} and name in ('name', 'first_name', 'firstName', 'last_name', 'lastName') group by 1
          having lower(concat_ws(' ', ${detail("name")}, ${detail("first_name", "firstName")}, ${detail("last_name", "lastName")})) like ${like}))`
    : sql``;
  // When each of them was here, and how far they got.
  await tx.execute(sql`drop table if exists pg_temp.ol_here`);
  await tx.execute(sql`create temp table ol_here on commit drop as
    with here as (select person, count(*)::int as visits, greatest(max(at), ${iso(w.from)}) as last from visits where workspace_id = ${ws} and until >= ${iso(w.from)} and at < ${iso(w.to)} group by 1),
    got as (select person, max(case kind when 'lead' then 1 when 'qualified' then 2 else 3 end) as stage, sum(value) filter (where kind in ('won', 'order')) as value from ol_sold where person is not null group by 1)
    select s.id, s.key, coalesce(h.visits, 0) as visits, h.last, g.stage, g.value from ol_staff s left join here h using (person) left join got g using (person) where h.person is not null or g.person is not null`);
  await tx.execute(sql`analyze ol_here`);
  await tx.execute(sql`drop table if exists pg_temp.ol_firms`);
  await tx.execute(sql`create temp table ol_firms on commit drop as
    with c as (select key, sum(visits)::int as visits, max(last) as last, max(stage) as stage, coalesce(sum(value), 0)::float8 as value from ol_here group by 1)
    select * from c where true ${found}`);
  const [all] = (
    await tx.execute<Record<Stage, number> & { found: number }>(
      sql`select count(*)::int as found, (count(*) filter (where stage = 1))::int as lead, (count(*) filter (where stage = 2))::int as qualified, (count(*) filter (where stage = 3))::int as won from ol_firms`,
    )
  ).rows;
  const { found: many, ...stages } = all!;
  const at = STAGES.indexOf(stage as Stage);
  const top = (
    await tx.execute<{
      key: string;
      name: string | null;
      domain: string | null;
      known: number;
      visits: number;
      last: string | null;
      stage: number | null;
      value: number;
      total: number;
    }>(sql`
      with top as (select c.*, count(*) over ()::int as total from ol_firms c ${at > 0 ? sql`where stage = ${at}` : sql``} order by last desc nulls last, visits desc, key limit ${MOST})
      select top.*, s.name, s.domain, s.known from top join (select key, max(company) as name, max(domain) as domain, count(*)::int as known from ol_staff where key in (select key from top) group by 1) s using (key)
      order by last desc nulls last, visits desc, key`)
  ).rows;
  if (!top.length) return { days: w.days, found: many, stages, total: 0, companies: [] };
  const keys = sql`(select value from jsonb_array_elements_text(${JSON.stringify(top.map((c) => c.key))}::jsonb))`;
  // The people to name, by who was here last.
  await tx.execute(sql`drop table if exists pg_temp.ol_named`);
  await tx.execute(sql`create temp table ol_named on commit drop as
    select * from (select s.id, s.key, s.email, h.last, row_number() over (partition by s.key order by h.last desc nulls last, s.id) as nth from ol_staff s left join ol_here h using (id) where s.key in ${keys}) x where nth <= ${NAMED}`);
  await tx.execute(sql`analyze ol_named`);
  const people = await named(tx, ws, LISTED);
  const days = (
    await tx.execute<{ key: string; day: number; n: number }>(sql`
      select s.key, floor(extract(epoch from (greatest(v.at, ${iso(w.from)}) - ${iso(w.from)})) / 86400)::int as day, count(*)::int as n
      from visits v join ol_staff s using (person) where v.workspace_id = ${ws} and v.until >= ${iso(w.from)} and v.at < ${iso(w.to)} and s.key in ${keys} group by 1, 2`)
  ).rows;
  const pages = (
    await tx.execute<{ key: string; page: string }>(sql`
      select key, page from (
        select key, page, row_number() over (partition by key order by count(*) desc, page) as nth from (
          select n.key, coalesce(nullif(e.body->'properties'->>'title', ''), nullif(e.body->'context'->'page'->>'title', ''), e.body->'properties'->>'path') as page
          from ol_named n join profiles p on p.workspace_id = ${ws} and (p.id = n.id or p.merged_into = n.id) join events e on e.workspace_id = ${ws} and e.profile_id = p.id
          where n.last is not null and e.type = 'page' and e.received_at >= ${iso(w.from)} and e.received_at < ${iso(w.to)}
        ) x where page is not null group by 1, 2
      ) y where nth <= 3 order by key, nth`)
  ).rows;
  const out = new Map(
    top.map((c) => [
      c.key,
      {
        key: c.key,
        name: c.name ?? word(c.domain ?? c.key),
        domain: c.domain,
        known: c.known,
        people: [],
        visits: c.visits,
        days: Array(w.days).fill(0),
        lastSeenAt: time(c.last),
        pages: [],
        stage: STAGES[c.stage ?? 0]!,
        value: c.value,
        currency: w.money.currency,
      } as Company,
    ]),
  );
  for (const { key, ...p } of people) out.get(key)!.people.push(p);
  for (const d of days) if (d.day >= 0 && d.day < w.days) out.get(d.key)!.days[d.day] = d.n;
  for (const p of pages) out.get(p.key)!.pages.push(p.page);
  return { days: w.days, found: many, stages, total: top[0]!.total, companies: [...out.values()] };
}
