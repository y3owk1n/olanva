import { fromFile, reportingCurrency, type Reporting } from "./currency.js";
import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { events, profiles, sources, workspaces, type Tx } from "@olanva/db";
import { commerce } from "@olanva/spec";
import { cameBy, channelOf, platformOf, siteOf, type Touch } from "./channels.js";
import { sitesOf } from "./sites.js";
import type { Spend, Totals } from "./words.js";

const DAY = 86_400_000;
// How many days a visit can earn what came after it (B247). A business takes longer to decide (B251).
export const LOOKBACK = { shop: 30, leads: 90 };
const STEPS = {
  shop: ["Product Viewed", "Product Added", "Checkout Started", "Order Completed"],
  leads: ["Lead Created", "Lead Qualified", "Deal Won"],
} as const;
// The CRM events that mean a lead is worth a salesperson's time. Salesforce converts, HubSpot qualifies.
export const QUALIFIED = ["Lead Qualified", "Lead Converted"];
export const WON = "Deal Won";
// The source that what is said of leads here comes in by (B339).
export const MARKED = "marked-leads";
const NOT_KNOWN = "Not known";

export const iso = (ms: number) => sql`${new Date(ms).toISOString()}::timestamptz`;
// A number sent as a number or as text. Anything else is no value.
const num = (e: SQL) => sql`(case when ${e} ~ '^-?[0-9]{1,15}([.][0-9]{1,30})?$' then (${e})::numeric end)`;
const prop = (k: string) => sql`(e.body->'properties'->>${sql.raw(`'${k}'`)})`;
// One person whichever device or id the event had, or null for someone who allowed no id.
export const person = sql`coalesce(p.merged_into::text, p.id::text, case when not e.ephemeral then e.anonymous_id end)`;
export const known = sql`left join profiles p on p.id = e.profile_id and p.workspace_id = e.workspace_id`;

// Visits in a window. One under way as it begins counts from then.
export const visits = (ws: string, from: number, to: number) => sql`
  visits as materialized (
    select person, greatest(at, ${iso(from)}) as at, source, medium, campaign, click, host, (source is null and click is null and host is null) as direct
    from visits where workspace_id = ${ws} and until >= ${iso(from)} and at < ${iso(to)}
  )`;

// A time Postgres can read. It knows no year 0 and no place 16 hours from London, and JavaScript does,
// so one event with either would break every page that reads it.
export const WHEN = sql.raw(
  "'^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,9})?)?(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])$'",
);
// When something happened. What an app or a file brings, or a till sends, can come long after, so its own time counts
// (B264). A site's or a server's counts when it arrives, as a clock out there may be wrong.
export const happened = sql`(case when (e.body->'context'->'connector' is not null or e.body->'context'->>'offline' in ('store', 'phone', 'other')) and e.body->>'timestamp' ~ ${WHEN} then least((e.body->>'timestamp')::timestamptz, e.received_at) else e.received_at end)`;
// Nothing happens after it arrives, so the first check lets the index leave out the rest.
const within = (from: number, to: number) =>
  sql`e.received_at >= ${iso(from)} and ${happened} >= ${iso(from)} and ${happened} < ${iso(to)}`;

// What an event was paid in: its own word, else what its source charges in, else what the workspace
// reports in (D39). A word no bank knows, such as RM, stays as it is, and is shown as having no rate.
const said = sql`nullif(upper(left(btrim(${prop("currency")}), 10)), '')`;
export const paidIn = (target: string | null) => sql`coalesce(${said}, s.currency, ${target}::text)`;
// What the goods in an order cost the business, when it says: the whole, or each product's (B348).
const cost = sql`coalesce(${num(prop("cost"))}, case when e.body->'properties'->'products'->0 ? 'cost' then (select case when bool_and(${num(sql`(i->>'cost')`)} is not null) then sum(${num(sql`(i->>'cost')`)} * coalesce(${num(sql`(i->>'quantity')`)}, 1)) end from jsonb_array_elements(e.body->'properties'->'products') i) end)`;
const amount = sql`coalesce(${num(prop("value"))}, ${num(prop("revenue"))}, ${num(prop("total"))})`;

// The conversions, once each however many copies came (D8). A copy's amount and currency are taken
// together, as a page may show one currency and the server charge another. The best copy has both,
// then comes from a server. value is in the target currency at the rate of the day, or null when
// there is none. Both this and visits are worked out once each, as Postgres can't tell how many
// there will be and would work them out again for every row it joins. The copies are read before they
// are ranked, as sorting them with their whole events takes far more room.
const sales = (
  ws: string,
  name: string | string[],
  from: number,
  to: number,
  target: string | null,
  as = "sales",
) => sql`
  ${sql.raw(as)}_copies as materialized (
    select e.event_id as id, e.name, ${happened} as at, ${person} as person, ${amount} as paid, ${cost} as cost, ${paidIn(target)} as currency, ${said} is null and s.currency is null as bare, ${said} is null as unsaid, s.type = 'browser' as browser, e.id as row
    from events e join sources s on s.id = e.source_id ${known}
    where e.workspace_id = ${ws} and e.name in (${sql.join(
      [name].flat().map((n) => sql`${n}`),
      sql`, `,
    )}) and ${within(from, to)}
      and not exists (select 1 from withdrawn_events t where t.workspace_id = e.workspace_id and t.event_id = e.event_id)
  ), ${sql.raw(as)} as materialized (
    select c.*, ol_convert(${ws}, c.paid, c.currency, ${target}, (c.at at time zone 'UTC')::date) as value from (
      select id, max(name) as name, min(at) as at, max(person) as person, (array_agg(paid order by rank))[1] as paid, (array_agg(cost order by cost is null, rank))[1] as cost, (array_agg(currency order by rank))[1] as currency, (array_agg(bare order by rank))[1] as bare from (
        select *, row_number() over (partition by id order by paid is null, unsaid, browser, row) as rank from ${sql.raw(as)}_copies
      ) copy group by id
    ) c
  )`;

// B269: money given back, once each, as a sale below zero. It counts on the day it was given back, and
// is credited to what brought the order. It is worth what it was on the order's own day, so an
// order refunded in full comes to nothing, and never more than the order was. One that names no
// amount is the whole order, and one with no rate known is left out, as its sale is. bought is when the order was, or the refund when no order is known.
const refunded = (ws: string, from: number, to: number, target: string | null) => sql`
  refunds as materialized (
    select distinct on (e.event_id) e.event_id as id, e.order_id, ${happened} as at, ${person} as person, abs(${amount}) as amount, ${paidIn(target)} as currency
    from events e join sources s on s.id = e.source_id ${known}
    where e.workspace_id = ${ws} and e.name = 'Order Refunded' and (${within(from, to)} or e.order_id in (select order_id from events e where e.workspace_id = ${ws} and e.name = 'Order Refunded' and ${within(from, to)})) order by e.event_id, ${amount} is null, ${said} is null, e.id
  ), ordered as materialized (
    select order_id, min(at) as at, max(person) as person, (array_agg(paid order by rank))[1] as paid, (array_agg(currency order by rank))[1] as currency from (
      select e.order_id, ${happened} as at, ${person} as person, ${amount} as paid, ${paidIn(target)} as currency, row_number() over (partition by e.order_id order by ${amount} is null, ${said} is null, s.type = 'browser', e.id) as rank
      from events e join sources s on s.id = e.source_id ${known}
      where e.workspace_id = ${ws} and e.name = 'Order Completed' and e.order_id in (select order_id from refunds)
    ) c group by order_id
  ), back as materialized (
    select id, at, bought, person, case when worth is null or full_ is null then worth else greatest(0, least(worth, full_ - coalesce(before, 0))) end as worth from (
      select x.*, sum(worth) over (partition by coalesce(order_id, id) order by at, id rows between unbounded preceding and 1 preceding) as before from (
        select r.id, r.order_id, r.at, coalesce(o.at, r.at) as bought, coalesce(o.person, r.person) as person,
          ol_convert(${ws}, coalesce(r.amount, o.paid), case when r.amount is null then o.currency else r.currency end, ${target}, (coalesce(o.at, r.at) at time zone 'UTC')::date) as worth,
          ol_convert(${ws}, o.paid, o.currency, ${target}, (o.at at time zone 'UTC')::date) as full_
        from refunds r left join ordered o on o.order_id = r.order_id
      ) x
    ) y where at >= ${iso(from)} and at < ${iso(to)}
  )`;
// Everything a period's charts count, read from the events once: each sale, lead and stage, and what
// counted by adding it up. made is what is left of its value once the goods are paid for, or null when
// nobody has said what they cost. new is filled in where it is asked for. Postgres n is 1 for a sale and 0 for money given back, so orders are
// counted by adding it up. Postgres keeps no count of a common table's rows and joins one badly, so
// this is a table of its own, gone when the transaction ends.
const KINDS = {
  "Order Completed": "order",
  "Lead Created": "lead",
  "Lead Qualified": "qualified",
  "Lead Converted": "qualified",
  [WON]: "won",
} as const;
type Kind = (typeof KINDS)[keyof typeof KINDS];
export async function gather(
  tx: Tx,
  ws: string,
  kinds: Kind[],
  from: number,
  to: number,
  target: string | null,
  taken: boolean,
) {
  const names = Object.entries(KINDS)
    .filter(([, k]) => kinds.includes(k))
    .map(([n]) => n);
  await tx.execute(sql`drop table if exists pg_temp.ol_sold`);
  await tx.execute(sql`create temp table ol_sold on commit drop as with ${sales(ws, names, from, to, target, "sold")}${taken ? sql`, ${refunded(ws, from, to, target)}` : sql``}
    select case name when 'Order Completed' then 'order' when 'Lead Created' then 'lead' when ${WON} then 'won' else 'qualified' end as kind, id, at, at as bought, person, paid, currency, bare, value, 1 as n,
      case when cost is not null and paid > 0 then value * (1 - cost / paid) else value * margin / 100 end as made, null::boolean as new
    from sold cross join (select margin from workspaces where id = ${ws}) m
    ${taken ? sql`union all select 'order', id, at, bought, person, null, null, false, -worth, 0, -worth * coalesce(margin, 100) / 100, null from back cross join (select margin from workspaces where id = ${ws}) m` : sql``}`);
  await tx.execute(sql`analyze ol_sold`);
}
// Someone, for counting. A number takes a quarter of the room an id does, and two people would share
// one only among billions.
export const who = sql`hashtextextended(person, 0)`;
// How a visit came, in one word for matching.
const wayOf = (r: Touch) => [r.source, r.medium, r.click, r.host].map((x) => x ?? "").join("\u001f");
// The visits a filter keeps, as a condition on a visit v. A channel is worked out here and not in the
// database, so it is first turned into the ways of coming that make it.
export async function kept(tx: Tx, w: Window, from: number): Promise<SQL> {
  if (!w.only) return sql`true`;
  const { channel, ...rest } = w.only;
  const parts = Object.entries(rest).map(([k, x]) =>
    x === "" ? sql`v.${sql.identifier(k)} is null` : sql`v.${sql.identifier(k)} = ${x}`,
  );
  if (channel !== undefined) {
    const ways = (
      await tx.execute<Touch>(
        sql`select source, medium, click, host from visits where workspace_id = ${w.ws} and until >= ${iso(from)} and at < ${iso(w.to)} group by 1, 2, 3, 4`,
      )
    ).rows;
    const ok = ways.filter((r) => channelOf(r) === channel).map(wayOf);
    parts.push(
      sql`concat_ws(chr(31), coalesce(v.source, ''), coalesce(v.medium, ''), coalesce(v.click, ''), coalesce(v.host, '')) = any(${sql.param(ok)}::text[])`,
    );
  }
  return sql`(${sql.join(parts, sql` and `)})`;
}

// Each thing in ol_sold with the visit that brought it (B247). A lead's later stages belong to what
// brought them before they became one (B251). With a filter, what another visit brought is taken out
// of ol_sold too, so every number after it is of the same visits.
export async function credit(tx: Tx, w: Window, model: Model, keep: SQL) {
  const { ws } = w;
  const look = LOOKBACK[w.kind];
  const leads = w.kind === "leads";
  await tx.execute(sql`drop table if exists pg_temp.ol_earned`);
  await tx.execute(sql`create temp table ol_earned on commit drop as
    with firsts as (select ${person} as person, min(${happened}) as at from events e ${known} where e.workspace_id = ${ws} and e.name = 'Lead Created' and ${leads}::boolean group by 1),
    anchored as (select s.*, least(s.bought, coalesce(f.at, s.bought)) as anchor from ol_sold s left join firsts f on f.person = s.person ${w.only ? sql`` : sql`where s.at >= ${iso(w.from)}`})
    select s.kind, s.id, s.at, s.value, s.n, s.made, s.new, v.person is not null as found, v.source, v.medium, v.campaign, v.click, v.host, v.content, v.term, v.site, v.page, v.country, v.device
    from anchored s left join lateral (
      select v.*, (source is null and click is null and host is null) as direct from visits v
      where workspace_id = ${ws} and v.person = s.person and v.until > s.anchor - make_interval(days => ${look}::int) and v.at > s.anchor - make_interval(days => ${look}::int) and v.at <= s.anchor + interval '1 minute' and v.at < ${iso(w.to)}
      order by ${pick(model)} limit 1
    ) v on true`);
  if (!w.only) return;
  await tx.execute(
    sql`delete from ol_earned v where not coalesce(${w.only.channel === NOT_KNOWN ? sql`not v.found` : sql`v.found and ${keep}`}, false)`,
  );
  await tx.execute(
    sql`delete from ol_sold s where not exists (select 1 from ol_earned e where e.kind = s.kind and e.id = s.id and e.n = s.n)`,
  );
}

// Room to count everyone in memory. Postgres' own 4 MB sends a busy shop's to disk.
export async function roomy(tx: Tx): Promise<void> {
  await tx.execute(sql`set local work_mem = '128MB'`);
}

const pick = (model: Model) => (model === "last" ? sql`direct, v.at desc` : sql`v.at`);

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

export async function performance(tx: Tx, w: Window, model: Model) {
  const { ws, tz } = w;
  // B336: how far back the time compared with is: just before, or the same dates a year ago.
  const lastYear = (at: number) => {
    const d = new Date(at + 12 * 3_600_000);
    const back = new Date(d);
    back.setUTCFullYear(d.getUTCFullYear() - 1);
    return Math.round((d.getTime() - back.getTime()) / DAY);
  };
  const back = w.against === "year" ? Math.max(w.days, lastYear(w.from)) : w.days;
  const before = w.from - back * DAY;
  const [first] = (
    await tx.execute<{ at: string | null }>(sql`select min(received_at) as at from events where workspace_id = ${ws}`)
  ).rows;
  const since = first?.at ? new Date(first.at) : null;
  // Compared only when events go back that far, and up to the same moment (B246).
  const compare = since !== null && since.getTime() <= before + DAY;
  const day = (at: SQL) => sql`(${at} at time zone ${tz})::date`;

  const leads = w.kind === "leads";
  const main: Kind = leads ? "lead" : "order";
  // Money comes with the order, or for leads with the deal the CRM closed.
  const pays: Kind = leads ? "won" : "order";
  const { currency } = w.money;
  const money = sql`coalesce(sum(value), 0)::float8`;
  await roomy(tx);
  await gather(
    tx,
    ws,
    w.views.length > 1 ? ["order", "lead", "qualified", "won"] : [main, "qualified", "won"],
    compare ? before : w.from,
    w.to,
    currency,
    !leads,
  );
  // B349: which orders were their buyer's first, as far back as events go. Asked only when there is an
  // ad's cost to set it against, as it reads every order there ever was.
  const [bought] =
    leads || w.only
      ? []
      : (
          await tx.execute(
            sql`select 1 from ad_costs where workspace_id = ${ws} and day >= ${iso(w.from - DAY)}::date and day <= ${iso(w.to)}::date limit 1`,
          )
        ).rows;
  if (bought)
    await tx.execute(sql`
      update ol_sold s set new = s.at <= f.at from (
        select ${person} as person, min(${happened}) as at from events e ${known} where e.workspace_id = ${ws} and e.name = 'Order Completed' and ${person} in (select person from ol_sold where kind = 'order' and n = 1 and at >= ${iso(w.from)}) group by 1
      ) f where f.person = s.person and s.kind = 'order' and s.n = 1 and s.at >= ${iso(w.from)}`);
  const keep = await kept(tx, w, compare ? before : w.from);
  await credit(tx, w, model, keep);
  // What was paid in each currency, and what of it no rate is known for (D39).
  const paidRows = (
    await tx.execute<{
      currency: string | null;
      orders: number;
      amount: number;
      value: number | null;
      bare: number;
      blank: number;
      unsaid: number;
    }>(sql`
      select currency, count(*) filter (where paid is not null)::int as orders, coalesce(sum(paid), 0)::float8 as amount, sum(value)::float8 as value, count(*) filter (where bare and paid is not null)::int as bare, count(*) filter (where paid is null)::int as blank, count(*) filter (where value is not null and made is null)::int as unsaid
      from ol_sold where kind = ${pays} and n = 1 and at >= ${iso(w.from)} group by 1 order by 2 desc, 1`)
  ).rows;

  const none: Totals = { sales: 0, orders: 0, visitors: 0, buyers: 0, qualified: 0, won: 0, spend: 0, made: 0 };
  const at_ = (days: Map<string, Totals>, d: string) => days.get(d) ?? days.set(d, { ...none }).get(d)!;
  // The period, and the one before it up to the same moment. A day of the one before is put under
  // the day it is drawn beside.
  const spans = [
    { past: false, from: w.from, to: w.to },
    ...(compare ? [{ past: true, from: before, to: w.to - back * DAY }] : []),
  ];
  const span = () => ({ byDay: new Map<string, Totals>(), totals: { ...none } });
  const [now, then] = [span(), compare ? span() : undefined];
  // The row for a day, or for the whole period when d is null.
  const into = (r: { past: boolean; d: string | null }) =>
    r.d === null ? (r.past ? then! : now).totals : at_((r.past ? then! : now).byDay, r.d);
  const shown = (past: SQL, d: SQL) =>
    sql`${past} as past, (${d} + case when ${past} then ${back}::int else 0 end)::text as d`;
  const counted = (
    await tx.execute<{ kind: Kind; past: boolean; d: string | null; sales: number; made: number; n: number }>(sql`
      select kind, ${shown(sql`past`, sql`d`)}, ${money} as sales, coalesce(sum(made), 0)::float8 as made, sum(n)::int as n
      from (select kind, at < ${iso(w.from)} as past, ${day(sql`at`)} as d, value, made, n from ol_sold where at >= ${iso(w.from)} or at < ${iso(w.to - back * DAY)}) s
      group by grouping sets ((kind, past, d), (kind, past))`)
  ).rows;
  for (const r of counted) {
    const x = into(r);
    if (r.kind === pays) [x.sales, x.made] = [r.sales, r.made];
    if (r.kind === main) x.orders = r.n;
    if ((r.kind === "qualified" || r.kind === "won") && (leads || r.d === null)) x[r.kind] = r.n;
  }
  // Who came each day, and who of them bought the day they came.
  const came = (
    await tx.execute<{ past: boolean; d: string | null; visitors: number; buyers: number }>(sql`
      with came as (${sql.join(
        spans.map(
          (s) =>
            sql`select ${s.past}::boolean as past, ${who} as person, ${day(sql`greatest(at, ${iso(s.from)})`)} as d from visits v where workspace_id = ${ws} and until >= ${iso(s.from)} and at < ${iso(s.to)} and ${keep} group by 2, 3`,
        ),
        sql` union all `,
      )}),
      bought as (select at < ${iso(w.from)} as past, ${who} as person, ${day(sql`at`)} as d from ol_sold where kind = ${main} and n = 1 and person is not null and (at >= ${iso(w.from)} or at < ${iso(w.to - back * DAY)}) group by 1, 2, 3)
      select ${shown(sql`past`, sql`d`)}, count(*)::int as visitors, count(b.person)::int as buyers from came c left join bought b using (past, person, d) group by past, d
      union all
      select past, null, count(*)::int, count(b.person)::int from (select past, person from came group by 1, 2) c left join (select past, person from bought group by 1, 2) b using (past, person) group by past`)
  ).rows;
  for (const r of came) Object.assign(into(r), { visitors: r.visitors, buyers: r.buyers });
  const [returned] = (
    await tx.execute<{ n: number; worth: number }>(
      sql`select count(*)::int as n, coalesce(-sum(value), 0)::float8 as worth from ol_sold where n = 0 and value < 0 and at >= ${iso(w.from)}`,
    )
  ).rows as [{ n: number; worth: number }];
  const list = Array.from({ length: w.days }, (_, i) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(w.from + i * DAY + DAY / 2)),
  );

  // Where each sale came from, and who came by each channel (B247). A lead's later stages belong
  // to what brought them before they became one (B251).
  type Raw = Touch & { campaign: string | null };
  type Earned = Raw & { kind: Kind; found: boolean; n: number; sales: number; made: number; fresh: number };
  const earned = (
    await tx.execute<Earned>(
      sql`select kind, found, source, medium, campaign, click, host, sum(n)::int as n, ${money} as sales, coalesce(sum(made), 0)::float8 as made, count(*) filter (where new)::int as fresh from ol_earned where at >= ${iso(w.from)} group by 1, 2, 3, 4, 5, 6, 7`,
    )
  ).rows;
  // Each way they came is given its channel here, then the people are counted there, so a busy
  // month's visitors never all travel.
  const recent = sql`visits v where workspace_id = ${ws} and until >= ${iso(w.from)} and at < ${iso(w.to)} and ${keep}`;
  const way = sql`concat_ws(chr(31), coalesce(source, ''), coalesce(medium, ''), coalesce(campaign, ''), coalesce(click, ''), coalesce(host, ''))`;
  const ways = (
    await tx.execute<Raw & { way: string }>(
      sql`select ${way} as way, source, medium, campaign, click, host from ${recent} group by source, medium, campaign, click, host`,
    )
  ).rows;
  const people = (
    await tx.execute<{ channel: string; campaign: string | null; n: number }>(sql`
      with ways as materialized (select * from jsonb_to_recordset(${JSON.stringify(ways.map((r) => ({ way: r.way, channel: channelOf(r), campaign: r.campaign })))}::jsonb) as x(way text, channel text, campaign text)),
      came as materialized (select ${who} as person, channel, w.campaign from (select person, ${way} as way from ${recent}) v join ways w using (way) group by 1, 2, 3)
      select channel, null as campaign, count(*)::int as n from (select person, channel from came group by 1, 2) c group by 1
      union all select channel, campaign, count(*)::int from came where campaign is not null group by 1, 2`)
  ).rows;
  type Row = { visitors: number; orders: number; qualified: number; won: number; sales: number };
  const blank = (): Row => ({ visitors: 0, orders: 0, qualified: 0, won: 0, sales: 0 });
  const channels = new Map<string, Row>();
  const campaigns = new Map<string, Row & { campaign: string; channel: string }>();
  const channel = (c: string) => channels.get(c) ?? channels.set(c, blank()).get(c)!;
  const campaign = (name: string, c: string) =>
    campaigns.get(`${c}\n${name}`) ??
    campaigns.set(`${c}\n${name}`, { campaign: name, channel: c, ...blank() }).get(`${c}\n${name}`)!;
  // The same by whose ad it was, as one name often runs on several platforms at once.
  const tagged = new Map<string, Tagged>();
  const tag = (name: string, r: Touch) => {
    const [ads, site] = [platformOf(r), siteOf(r)];
    const key = `${ads}\n${site}\n${name}`;
    return (
      tagged.get(key) ??
      tagged
        .set(key, {
          campaign: name,
          platform: ads ?? site,
          paid: ads !== null,
          orders: 0,
          won: 0,
          sales: 0,
          made: 0,
          fresh: 0,
        })
        .get(key)!
    );
  };
  const platforms = new Map<string, Brought>();
  const platform = (p: string) =>
    platforms.get(p) ?? platforms.set(p, { orders: 0, won: 0, sales: 0, made: 0, fresh: 0 }).get(p)!;
  const share = (kind: Kind, key: "orders" | "qualified" | "won") => {
    for (const r of earned) {
      if (r.kind !== kind) continue;
      const c = r.found ? channelOf(r) : NOT_KNOWN;
      const ads = r.found ? platformOf(r) : null;
      for (const x of [channel(c), ...(r.found && r.campaign ? [campaign(r.campaign, c)] : [])]) {
        x[key] += r.n;
        if (kind === pays) x.sales += r.sales;
      }
      for (const x of [...(ads ? [platform(ads)] : []), ...(r.found && r.campaign ? [tag(r.campaign, r)] : [])]) {
        if (key !== "qualified") x[key] += r.n;
        x.fresh += r.fresh;
        if (kind === pays) {
          x.sales += r.sales;
          x.made += r.made;
        }
      }
    }
  };
  share(main, "orders");
  if (leads) {
    share("qualified", "qualified");
    share("won", "won");
  }
  for (const r of people) (r.campaign ? campaign(r.campaign, r.channel) : channel(r.channel)).visitors = r.n;
  for (const r of ways) if (r.campaign) tag(r.campaign, r);
  const ranked = <T extends Row>(xs: T[]) =>
    xs.sort((a, b) => b.sales - a.sales || b.orders - a.orders || b.visitors - a.visitors);

  // What sold. A product's name can be on the order or only on the pages that showed it.
  const products = leads
    ? []
    : (
        await tx.execute<{ id: string; name: string | null; units: number; sales: number }>(sql`
      with bought as (
        select distinct on (e.event_id) e.event_id, ${paidIn(currency)} as currency, (${happened} at time zone 'UTC')::date as day,
          case when jsonb_typeof(e.body->'properties'->'products') = 'array' then e.body->'properties'->'products' else jsonb_build_array(e.body->'properties') end as items
        from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.name = ${w.conversion} and ${within(w.from, w.to)} ${w.only ? sql`and e.event_id in (select id from ol_sold)` : sql``}
        order by e.event_id, jsonb_typeof(e.body->'properties'->'products') nulls last, s.type = 'browser', e.id
      ), items as (
        select coalesce(i->>'product_id', i->>'sku', i->>'id') as id, i->>'name' as name, coalesce(${num(sql`(i->>'quantity')`)}, 1) as units, ol_convert(${ws}, ${num(sql`(i->>'price')`)}, currency, ${currency}, day) as price
        from bought, jsonb_array_elements(items) i
      )
      select id, max(name) as name, sum(units)::float8 as units, coalesce(sum(units * price), 0)::float8 as sales from items where id is not null group by id order by 4 desc, 3 desc, 1 limit 8`)
      ).rows;

  // B257: what the ads cost on these days, by the ad accounts' own days.
  const local = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at));
  // A platform only files tell of, whose last cost is days before the period's end. Its sales go on
  // counting, so what it gave back would look better than it is (B272).
  const ended = (
    await tx.execute<{ platform: string; day: string }>(sql`
    select a.platform, max(a.day)::text as day from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and a.platform <> 'other' group by 1
    having bool_and(${fromFile}) and max(a.day) >= ${list[0]!}::date and max(a.day) < ${list.at(-1)!}::date - 2 order by 1`)
  ).rows;
  const paidNow = await costsOf(tx, ws, currency, list[0]!, list.at(-1)!);
  const paidThen = then
    ? await costsOf(tx, ws, currency, local(before + DAY / 2), local(before + (w.days - 0.5) * DAY))
    : [];
  // What the other side of the business got from each campaign, by name.
  const other_ = new Set(
    earned.flatMap((r) =>
      r.campaign && w.views.length > 1 && (leads ? r.kind === "order" : r.kind === "lead" || r.kind === "won")
        ? [r.campaign]
        : [],
    ),
  );
  // What an ad cost can't be split by page or country, so with a filter none is said.
  // B348: worked out only when every sale says what it cost, or the business said what it keeps of each.
  const [said_] = (
    await tx.execute<{ margin: number | null }>(sql`select margin::float8 as margin from workspaces where id = ${ws}`)
  ).rows;
  const profit = {
    margin: said_?.margin ?? null,
    known:
      (said_?.margin ?? null) !== null || (paidRows.some((r) => r.value !== null) && paidRows.every((r) => !r.unsaid)),
  };
  const { spend, mine } = spendOf(
    w.only ? [] : paidNow,
    then ? paidThen : null,
    currency,
    platforms,
    [...tagged.values()],
    other_,
  );
  if (spend) {
    spend.ended = ended;
    if (!profit.known) [spend.made, spend.campaigns] = [null, spend.campaigns.map((c) => ({ ...c, made: null }))];
    now.totals.spend = spend.total;
    if (then) then.totals.spend = spend.previous ?? 0;
    for (const c of paidNow) if (mine(c)) at_(now.byDay, c.day).spend += c.spend!;
    for (const c of paidThen)
      if (then && mine(c)) at_(then.byDay, local(Date.parse(`${c.day}T12:00:00Z`) + back * DAY)).spend += c.spend!;
  }

  return {
    since,
    days: w.days,
    // The days shown, first and last, where the viewer is.
    from: list[0]!,
    to: list.at(-1)!,
    only: w.only ?? null,
    // What the time before is, and whether there is a last year to compare with.
    against: w.against ?? null,
    year: since !== null && since.getTime() <= w.from - (lastYear(w.from) - 1) * DAY,
    // How many sites the business has, as one needs no telling apart (B329).
    sites: (await sitesOf(tx, ws)).size,
    kind: w.kind,
    views: w.views,
    also: w.also,
    conversion: w.conversion,
    model,
    currency,
    // Whether its people chose the currency, or it is only the one they are paid in most.
    chosen: w.money.chosen,
    // What was paid in each currency, and its worth here. No worth means no rate is known, and
    // those sales are in no total. bare came with no currency, from a source nobody has said it for,
    // and blank with no amount.
    paid: paidRows
      .filter((r) => r.orders && r.currency)
      .map(({ currency: c, orders, amount, value }) => ({ currency: c!, orders, amount, value })),
    bare: paidRows.reduce((n, r) => n + r.bare, 0),
    blank: paidRows.reduce((n, r) => n + r.blank, 0),
    // Given back on these days, and off the sales above (B269).
    refunds: { count: returned.n, amount: returned.worth },
    totals: now.totals,
    previous: then?.totals ?? null,
    series: list.map((d) => ({
      day: d,
      ...(now.byDay.get(d) ?? none),
      previous: then ? (then.byDay.get(d) ?? none) : null,
    })),
    channels: ranked([...channels].map(([name, x]) => ({ channel: name, ...x }))),
    campaigns: ranked([...campaigns.values()]).slice(0, 8),
    products,
    spend,
    profit,
  };
}

export const BY = ["site", "page", "exit", "country", "device", "content", "term", "host"] as const;
export type By = (typeof BY)[number];
export type Broken = {
  name: string | null;
  note: string | null;
  visitors: number;
  visits: number;
  quick: number;
  orders: number;
  won: number;
  sales: number;
};

// B320: the same visitors and sales by one fact of the visit: the page it began on, the country and so
// on. quick is how many visits opened one page and left within ten seconds. Where a visit ended says
// nothing of what brought a sale, so those pages carry none.
export async function breakdown(
  tx: Tx,
  w: Window,
  model: Model,
  by: By,
): Promise<{ days: number; kind: Window["kind"]; currency: string | null; rows: Broken[] }> {
  const { ws } = w;
  const leads = w.kind === "leads";
  const { currency } = w.money;
  await roomy(tx);
  const keep = await kept(tx, w, w.from);
  const name = sql.identifier(by);
  // An ad's name alone rarely says whose it was, nor a path which site it is on.
  const several = (by === "page" || by === "exit") && (await sitesOf(tx, ws)).size > 1;
  const note =
    by === "content" ? sql`campaign` : several ? sql.identifier(by === "page" ? "site" : "exit_site") : sql`null::text`;
  const sold = by !== "exit";
  if (sold) {
    await gather(tx, ws, leads ? ["lead", "won"] : ["order"], w.from, w.to, currency, !leads);
    await credit(tx, w, model, keep);
  }
  const rows = (
    await tx.execute<Broken>(sql`
      with came as (
        select name, note, count(*)::int as visitors, sum(visits)::int as visits, sum(quick)::int as quick from (
          select v.${name} as name, ${note} as note, ${who} as who, count(*) as visits, count(*) filter (where pages <= 1 and until - at < interval '10 seconds') as quick
          from visits v where workspace_id = ${ws} and until >= ${iso(w.from)} and at < ${iso(w.to)} and ${keep} group by 1, 2, 3
        ) x group by 1, 2
      ), sold as (${
        sold
          ? sql`select ${name} as name, ${note} as note, coalesce(sum(n) filter (where kind = ${leads ? "lead" : "order"}), 0)::int as orders, coalesce(sum(n) filter (where kind = 'won'), 0)::int as won, coalesce(sum(value) filter (where kind = ${leads ? "won" : "order"}), 0)::float8 as sales from ol_earned where found and at >= ${iso(w.from)} group by 1, 2`
          : sql`select null::text as name, null::text as note, 0 as orders, 0 as won, 0::float8 as sales where false`
      })
      select coalesce(c.name, s.name) as name, coalesce(c.note, s.note) as note, coalesce(visitors, 0) as visitors, coalesce(visits, 0) as visits, coalesce(quick, 0) as quick, coalesce(orders, 0) as orders, coalesce(won, 0) as won, coalesce(sales, 0) as sales
      from came c full join sold s on (coalesce(c.name, chr(31)), coalesce(c.note, chr(31))) = (coalesce(s.name, chr(31)), coalesce(s.note, chr(31)))
      order by sales desc, orders desc, visitors desc, 1 limit 100`)
  ).rows;
  return { days: w.days, kind: w.kind, currency, rows };
}

// B327: visits begun and what sold, by the day of the week and the hour where the viewer is. day is 1
// for Monday to 7. A refund has no hour worth knowing, so sales here are before them.
export type Hour = { day: number; hour: number; visits: number; orders: number; sales: number };
export async function times(
  tx: Tx,
  w: Window,
  model: Model,
): Promise<{ days: number; kind: Window["kind"]; currency: string | null; hours: Hour[] }> {
  const leads = w.kind === "leads";
  await roomy(tx);
  const keep = await kept(tx, w, w.from);
  await gather(tx, w.ws, [leads ? "lead" : "order"], w.from, w.to, w.money.currency, false);
  if (w.only) await credit(tx, w, model, keep);
  const slot = (at: SQL) =>
    sql`extract(isodow from ${at} at time zone ${w.tz})::int as day, extract(hour from ${at} at time zone ${w.tz})::int as hour`;
  const hours = (
    await tx.execute<Hour>(sql`
      select day, hour, sum(visits)::int as visits, sum(orders)::int as orders, sum(sales)::float8 as sales from (
        select ${slot(sql`at`)}, count(*) as visits, 0 as orders, 0 as sales from visits v where workspace_id = ${w.ws} and at >= ${iso(w.from)} and at < ${iso(w.to)} and ${keep} group by 1, 2
        union all select ${slot(sql`at`)}, 0, sum(n), coalesce(sum(value), 0) from ol_sold group by 1, 2
      ) x group by 1, 2 order by 1, 2`)
  ).rows;
  return { days: w.days, kind: w.kind, currency: w.money.currency, hours };
}

// B324: the period's orders by whether it was the buyer's first, and how many first-time buyers buy
// again. A first order is the first one Olanva knows of, so orders are read from the start. Money
// given back counts with the order it was for.
export type Bought = { people: number; orders: number; sales: number };
export async function returning(tx: Tx, w: Window, model: Model) {
  const { ws } = w;
  const { currency } = w.money;
  const none: Bought = { people: 0, orders: 0, sales: 0 };
  const out = {
    days: w.days,
    currency,
    first: { ...none },
    again: { ...none },
    unknown: { ...none },
    within: [] as { days: number; of: number; came: number }[],
    typical: null as number | null,
  };
  if (w.kind === "leads") return out;
  await roomy(tx);
  await gather(tx, ws, ["order"], 0, w.to, currency, true);
  await tx.execute(sql`drop table if exists pg_temp.ol_buyers`);
  await tx.execute(
    sql`create temp table ol_buyers on commit drop as select person, min(at) filter (where k = 1) as first, min(at) filter (where k = 2) as second from (select person, at, row_number() over (partition by person order by at, id) as k from ol_sold where n = 1 and person is not null) o group by 1`,
  );
  await tx.execute(sql`delete from ol_sold where at < ${iso(w.from)}`);
  if (w.only) await credit(tx, w, model, await kept(tx, w, w.from));
  const rows = (
    await tx.execute<Bought & { who: "first" | "again" | "unknown" }>(sql`
      select case when b.person is null then 'unknown' when s.bought <= b.first then 'first' else 'again' end as who, count(distinct s.person) filter (where n = 1)::int as people, sum(n)::int as orders, coalesce(sum(value), 0)::float8 as sales
      from ol_sold s left join ol_buyers b on b.person = s.person group by 1`)
  ).rows;
  for (const { who: k, ...x } of rows) out[k] = x;
  // Of everyone, whatever the filter, and only those whose time to come back has fully passed.
  out.within = (
    await tx.execute<{ days: number; of: number; came: number }>(sql`
      select d as days, count(*)::int as of, count(*) filter (where second < first + make_interval(days => d))::int as came
      from ol_buyers cross join unnest(array[30, 60, 90]) d where first <= ${iso(w.to)} - make_interval(days => d) group by 1 order by 1`)
  ).rows;
  const [t] = (
    await tx.execute<{ typical: number | null }>(
      sql`select (extract(epoch from percentile_cont(0.5) within group (order by second - first)) / 86400)::float8 as typical from ol_buyers where second is not null`,
    )
  ).rows;
  out.typical = t?.typical ?? null;
  return out;
}

// B321: who is on the site now: anyone who did something in the last five minutes.
export async function here(tx: Tx, ws: string, now: number) {
  const several = (await sitesOf(tx, ws)).size > 1;
  const rows = (
    await tx.execute<Touch & { exit: string | null; country: string | null; n: number }>(
      sql`select source, medium, click, host, ${several ? sql`coalesce(exit_site, '') || exit` : sql`exit`} as exit, country, count(distinct person)::int as n from visits where workspace_id = ${ws} and until > ${iso(now - 5 * 60_000)} group by 1, 2, 3, 4, 5, 6`,
    )
  ).rows;
  const top = (f: (r: (typeof rows)[number]) => string | null) => {
    const m = new Map<string | null, number>();
    for (const r of rows) m.set(f(r), (m.get(f(r)) ?? 0) + r.n);
    return [...m]
      .map(([name, people]) => ({ name, people }))
      .sort((a, b) => b.people - a.people || (a.name ?? "").localeCompare(b.name ?? ""))
      .slice(0, 5);
  };
  return {
    people: rows.reduce((n, r) => n + r.n, 0),
    pages: top((r) => r.exit),
    channels: top(channelOf),
    countries: top((r) => r.country),
  };
}

type Brought = { orders: number; won: number; sales: number; made: number; fresh: number };
// paid says the link calls it an ad, so its platform's own sum has it already.
type Tagged = Brought & { campaign: string; platform: string | null; paid: boolean };
type Cost = {
  id: string;
  platform: string;
  campaign: string;
  channel: string;
  currency: string;
  amount: number;
  spend: number | null;
  clicks: number;
};
// What each ad campaign cost, by the ad accounts' own days. A file is passed over on a day the
// platform itself told of.
export const costsOf = async (
  tx: Tx,
  ws: string,
  currency: string | null,
  from: string,
  to: string,
): Promise<(Cost & { day: string })[]> =>
  (
    await tx.execute<Cost & { day: string }>(sql`
    select a.day::text as day, a.campaign_id as id, a.platform, (array_agg(a.campaign order by a.day desc))[1] as campaign, (array_agg(a.channel order by a.day desc))[1] as channel, a.currency, sum(a.spend)::float8 as amount, ol_convert(${ws}, sum(a.spend)::numeric, a.currency, ${currency}, a.day)::float8 as spend, sum(a.clicks)::int as clicks
    from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and a.day >= ${from}::date and a.day <= ${to}::date
      and not (${fromFile} and exists (select 1 from ad_costs b join sources t on t.id = b.source_id where b.workspace_id = a.workspace_id and b.platform = a.platform and b.day = a.day and t.module <> 'csv'))
    group by a.day, a.campaign_id, a.platform, a.currency`)
  ).rows;
const keyOf = (c: Cost) => `${c.platform}\n${c.id}`;
// A campaign's name as a link and an ad account might each write it.
export const plain = (n: string) =>
  n
    .toLowerCase()
    .replace(/[\s_+-]+/g, " ")
    .trim();

// Each ad campaign next to the sales that carry its name, or its id, on their link, and came by its
// own platform when the link says which (B271). A cost no rate is known for is named apart (D39).
// mine says which costs the total holds.
function spendOf(
  costs: Cost[],
  before: Cost[] | null,
  currency: string | null,
  platforms: Map<string, Brought>,
  campaigns: Tagged[],
  other: Set<string>,
): { spend: Spend | null; mine: (c: Cost) => boolean } {
  const left = new Map<string, number>();
  for (const c of costs) if (c.spend === null) left.set(c.currency, (left.get(c.currency) ?? 0) + c.amount);
  if (!currency || !costs.some((c) => c.amount)) return { spend: null, mine: () => false };
  const rows = new Map<string, Spend["campaigns"][number] & { names: Set<string> }>();
  for (const c of costs) {
    if (c.spend === null) continue;
    const key = keyOf(c);
    const x =
      rows.get(key) ??
      rows
        .set(key, {
          campaign: c.campaign,
          platform: c.platform,
          channel: c.channel,
          spend: 0,
          clicks: 0,
          matched: false,
          orders: 0,
          won: 0,
          sales: 0,
          made: 0,
          fresh: 0,
          names: new Set([c.id]),
        })
        .get(key)!;
    x.spend += c.spend;
    x.clicks += c.clicks;
    x.names.add(plain(c.campaign));
  }
  const names = (x: { names: Set<string> }, campaign: string) => x.names.has(campaign) || x.names.has(plain(campaign));
  // Sales a campaign's name ties to an ad whose platform the link doesn't say, such as a podcast's.
  const beside: Brought[] = [];
  const costly = new Set(costs.map((c) => c.platform));
  for (const c of campaigns) {
    const named = [...rows.values()].filter((r) => names(r, c.campaign));
    // With nothing to tell two platforms' campaigns apart, neither is given the sale.
    const x = c.platform
      ? (named.find((r) => r.platform === c.platform) ?? named.find((r) => r.platform === "other"))
      : (named.find((r) => r.platform === "other") ?? (named.length === 1 ? named[0] : undefined));
    if (!x) continue;
    if (!c.paid || !costly.has(c.platform!)) beside.push(c);
    x.matched = true;
    x.orders += c.orders;
    x.won += c.won;
    x.sales += c.sales;
    x.made = (x.made ?? 0) + c.made;
    x.fresh += c.fresh;
  }
  const away = new Map([...rows].filter(([, x]) => !x.orders && !x.won && [...other].some((c) => names(x, c))));
  for (const id of away.keys()) rows.delete(id);
  const mine = (c: Cost) => c.spend !== null && !away.has(keyOf(c));
  const paid = [
    ...[...new Set(costs.filter(mine).map((c) => c.platform))].flatMap((p) => platforms.get(p) ?? []),
    ...beside,
  ];
  const sum = (k: keyof Brought) => paid.reduce((n, c) => n + c[k], 0);
  const add = (xs: { spend: number | null }[]) => xs.reduce((n, c) => n + (c.spend ?? 0), 0);
  if (!rows.size && !left.size) return { spend: null, mine: () => false };
  return {
    mine,
    spend: {
      total: add([...rows.values()]),
      previous: before && add(before.filter(mine)),
      currency,
      left: [...left].map(([c, amount]) => ({ currency: c, amount })),
      orders: sum("orders"),
      won: sum("won"),
      sales: sum("sales"),
      made: sum("made"),
      fresh: sum("fresh"),
      ended: [],
      elsewhere: away.size
        ? { campaigns: [...away.values()].map((x) => x.campaign), spend: add([...away.values()]) }
        : null,
      campaigns: [...rows.values()]
        .sort((a, b) => b.spend - a.spend)
        .slice(0, 12)
        .map(({ names: _, ...x }) => x),
    },
  };
}

// A workspace's usual steps. A stage its CRM never sends is left out, and one CRM converts a lead
// where another qualifies it.
export async function usual(tx: Tx, w: Window): Promise<string[]> {
  if (w.kind === "shop") return [...STEPS.shop];
  const sent = new Set(
    (
      await tx.execute<{ name: string }>(
        sql`select distinct name from events where workspace_id = ${w.ws} and name in ('Lead Qualified', 'Lead Converted', 'Deal Won')`,
      )
    ).rows.map((r) => r.name),
  );
  return STEPS.leads.flatMap((s, i) =>
    i === 0 || sent.has(s) ? [s] : s === "Lead Qualified" && sent.has("Lead Converted") ? ["Lead Converted"] : [],
  );
}

// B248: how far each visitor got, by the channel that brought them.
export async function journeys(tx: Tx, w: Window, model: Model, steps: string[]) {
  const { ws } = w;
  const at = sql.join(
    steps.map((s, i) => sql`when ${s} then ${i + 1}::int`),
    sql` `,
  );
  const names = sql.join(
    steps.map((s) => sql`${s}`),
    sql`, `,
  );
  const firsts = sql.join(
    steps.map((_, i) => sql`min(at) filter (where step = ${i + 1}::int) as ${sql.raw(`s${i}`)}`),
    sql`, `,
  );
  const look = LOOKBACK[w.kind];
  await roomy(tx);
  // Everyone who took a step on these days: how far they got, and when they first took each, going
  // back as far as a visit can earn what came after it.
  await tx.execute(sql`drop table if exists pg_temp.ol_did`);
  await tx.execute(sql`create temp table ol_did on commit drop as
    with did as materialized (
      select hashtextextended(${person}, 0) as who, case e.name ${at} end as step, e.ephemeral, e.received_at, ${happened} as at from events e ${known}
      where e.workspace_id = ${ws} and e.name in (${names}) and e.received_at >= ${iso(w.from - look * DAY)} and e.received_at < ${iso(w.to)}
    )
    select who, max(step) filter (where at >= ${iso(w.from)} and at < ${iso(w.to)} and not ephemeral) as reached, ${firsts}
    from did where who is not null group by 1 having max(received_at) >= ${iso(w.from)}`);
  await tx.execute(sql`analyze ol_did`);
  const rows = (
    await tx.execute<Touch & { reached: number; n: number }>(sql`
      with came as (
        select distinct on (who) who, source, medium, click, host
        from (select ${who} as who, greatest(at, ${iso(w.from)}) as at, source, medium, click, host, (source is null and click is null and host is null) as direct from visits v where workspace_id = ${ws} and until >= ${iso(w.from)} and at < ${iso(w.to)} and ${await kept(tx, w, w.from)}) v
        order by who, ${pick(model)}
      )
      select source, medium, click, host, coalesce(reached, 0) as reached, count(*)::int as n from came left join ol_did using (who) group by 1, 2, 3, 4, 5`)
  ).rows;
  // reached[i] is how many got to step i or past it. The first is everyone who came.
  const channels = new Map<string, number[]>();
  for (const r of rows) {
    const c = channelOf(r);
    const x = channels.get(c) ?? channels.set(c, Array(steps.length + 1).fill(0)).get(c)!;
    for (let i = 0; i <= r.reached; i++) x[i]! += r.n;
  }
  const list = [...channels]
    .map(([channel, reached]) => ({ channel, reached }))
    .sort((a, b) => b.reached[0]! - a.reached[0]! || a.channel.localeCompare(b.channel));

  // For the people who bought, or for leads got in touch: which visit it was, and how long after
  // the first.
  const last = w.kind === "leads" ? steps[0]! : steps.at(-1)!;
  const took = (
    await tx.execute<{ visit: number; n: number; days: number }>(sql`
      with ${sales(ws, last, w.from, w.to, w.money.currency)},
      firsts as (select person, min(at) as at from sales where person is not null group by 1),
      counted as (
        select v.visit, extract(epoch from (f.at - v.first)) / 86400 as days from firsts f cross join lateral (
          select count(*)::int as visit, greatest(min(at), ${iso(w.from - look * DAY)}) as first from visits where workspace_id = ${ws} and person = f.person and until >= ${iso(w.from - look * DAY)} and at <= f.at + interval '1 minute' and at < ${iso(w.to)}) v
        where v.visit > 0)
      select least(visit, 5) as visit, count(*)::int as n, percentile_cont(0.5) within group (order by days)::float8 as days from counted group by 1 order by 1`)
  ).rows;
  // The usual days from one step to the next, for those who took both (B251).
  const waits = steps
    .slice(1)
    .map(
      (_, i) =>
        `percentile_cont(0.5) within group (order by extract(epoch from (s${i + 1} - s${i})) / 86400) filter (where s${i + 1} >= s${i})::float8 as w${i}`,
    )
    .join(", ");
  const [pace] = waits
    ? (await tx.execute<Record<string, number | null>>(sql`select ${sql.raw(waits)} from ol_did`)).rows
    : [];
  return {
    days: w.days,
    kind: w.kind,
    views: w.views,
    model,
    steps,
    reached: Array.from({ length: steps.length + 1 }, (_, i) => list.reduce((n, c) => n + c.reached[i]!, 0)),
    channels: list,
    took: Array.from({ length: 5 }, (_, i) => ({
      visit: i + 1,
      people: took.find((t) => t.visit === i + 1)?.n ?? 0,
      days: took.find((t) => t.visit === i + 1)?.days ?? null,
    })),
    pace: steps.slice(1).map((_, i) => pace?.[`w${i}`] ?? null),
  };
}

const KEPT = 400;
const QUIET = 30 * 60_000;
type Body = {
  properties?: Record<string, unknown>;
  context?: { campaign?: Record<string, string>; page?: { url?: string; search?: string; referrer?: string } };
};
// A page by its title, else its path.
const pageOf = (b: Body): string | null => {
  const [title, path] = [
    b.properties?.["title"] ?? (b.context?.page as { title?: unknown } | undefined)?.title,
    b.properties?.["path"],
  ];
  return typeof title === "string" && title ? title : typeof path === "string" && path ? path : null;
};
// B249: a person's events as visits, newest first. An event from the shop's server joins the
// visit it happened in, or stands alone.
export async function story(tx: Tx, ws: string, id: string) {
  const e = alias(events, "e");
  const [p] = await tx
    .select()
    .from(profiles)
    .where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
  if (!p) return null;
  const root = p.mergedInto ?? p.id;
  const all = await tx
    .select({ id: profiles.id })
    .from(profiles)
    .where(and(eq(profiles.workspaceId, ws), or(eq(profiles.id, root), eq(profiles.mergedInto, root))));
  const rows = await tx
    .select({
      eventId: e.eventId,
      at: sql<string>`${happened}`,
      type: e.type,
      name: e.name,
      body: e.body,
      source: sources.name,
      from: sources.type,
      module: sources.module,
    })
    .from(e)
    .innerJoin(sources, eq(sources.id, e.sourceId))
    .where(
      and(
        eq(e.workspaceId, ws),
        inArray(
          e.profileId,
          all.map((x) => x.id),
        ),
      ),
    )
    .orderBy(desc(sql`${happened}`), desc(e.id))
    .limit(KEPT);
  // A product seen once with its name keeps it wherever only its id is given.
  const names = new Map<string, string>();
  for (const r of rows)
    for (const x of commerce((r.body as Body).properties).products) if (x.name) names.set(x.id, x.name);

  type Did = {
    eventId: string;
    at: Date;
    type: string;
    name: string | null;
    products: { id: string; name: string | null }[];
    value: number | null;
    currency: string | null;
    page: string | null;
  };
  // place is where something off the site was, or the app that told of it.
  type Visit = {
    at: Date;
    until: Date;
    channel: string | null;
    campaign: string | null;
    source: string;
    place: string | null;
    did: Did[];
  };
  const own = await sitesOf(tx, ws);
  const out: Visit[] = [];
  const seen = new Set<string>();
  let visit: Visit | undefined;
  const landed = new Set<Visit>();
  // The campaign or ad click the visit last came by.
  let by: string | null = null;
  for (const row of rows.reverse()) {
    const r = { ...row, at: new Date(row.at) };
    // The site's copy and the server's are one event.
    if (seen.has(r.eventId)) continue;
    seen.add(r.eventId);
    const body = r.body as Body;
    const context = body.context as { offline?: string; connector?: { title?: string } } | undefined;
    const place =
      context?.offline ??
      (r.source === MARKED
        ? "marked"
        : r.module === "csv"
          ? "file"
          : r.from === "connector"
            ? (context?.connector?.title ?? r.source)
            : null);
    const came =
      r.from === "browser" ||
      (r.from === "connector" && (body.context as { arrived?: unknown } | undefined)?.arrived === true)
        ? cameBy(body.context, own)
        : undefined;
    // Won back by another campaign, it is another visit, as Performance counts it.
    const back = !!visit && !!came?.by && landed.has(visit) && came.by !== by;
    // What happened in a store is no part of a visit to the site.
    if (
      !visit ||
      back ||
      r.at.getTime() - visit.until.getTime() > QUIET ||
      (place !== visit.place && !!(context?.offline || r.module === "csv" || visit.place))
    )
      (out.push((visit = { at: r.at, until: r.at, channel: null, campaign: null, source: r.source, place, did: [] })),
        (by = null));
    if (came?.by) by = came.by;
    // How they came is on the first event that says. An identify can arrive before the page.
    const says = !!(body.context?.campaign ?? body.context?.page);
    if (came && (visit.channel === null || (says && !landed.has(visit)))) {
      if (says) landed.add(visit);
      visit.channel = came.channel;
      visit.campaign = came.campaign;
    }
    visit.until = r.at;
    const bought = commerce(body.properties);
    visit.did.push({
      eventId: r.eventId,
      at: r.at,
      type: r.type,
      name: r.name,
      products: bought.products.map((x) => ({ id: x.id, name: names.get(x.id) ?? null })),
      value: r.type === "track" ? (bought.value ?? null) : null,
      currency: bought.currency ?? null,
      page: r.type === "page" ? pageOf(body) : null,
    });
  }
  return { visits: out.reverse(), more: rows.length === KEPT };
}
