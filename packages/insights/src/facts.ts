// The pieces every report is asked with: who, when, how much, and what was sold.
import { type Tx } from "@olanva/db";
import { type SQL, sql } from "drizzle-orm";

export const DAY = 86_400_000;

// How many days a visit can earn what came after it (B247). A business takes longer to decide (B251).
export const LOOKBACK = { shop: 30, leads: 90 };

export const STEPS = {
  shop: ["Product Viewed", "Product Added", "Checkout Started", "Order Completed"],
  leads: ["Lead Created", "Lead Qualified", "Deal Won"],
} as const;

// The CRM events that mean a lead is worth a salesperson's time. Salesforce converts, HubSpot qualifies.
export const QUALIFIED = ["Lead Qualified", "Lead Converted"];

export const WON = "Deal Won";

// The source that what is said of leads here comes in by (B339).
export const MARKED = "marked-leads";

export const NOT_KNOWN = "Not known";

export const iso = (ms: number) => sql`${new Date(ms).toISOString()}::timestamptz`;

// A number sent as a number or as text. Anything else is no value.
export const num = (e: SQL) => sql`(case when ${e} ~ '^-?[0-9]{1,15}([.][0-9]{1,30})?$' then (${e})::numeric end)`;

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
export const within = (from: number, to: number) =>
  sql`e.received_at >= ${iso(from)} and ${happened} >= ${iso(from)} and ${happened} < ${iso(to)}`;

// What an event was paid in: its own word, else what its source charges in, else what the workspace
// reports in (D39). A word no bank knows, such as RM, stays as it is, and is shown as having no rate.
const said = sql`nullif(upper(left(btrim(${prop("currency")}), 10)), '')`;

export const paidIn = (target: string | null) => sql`coalesce(${said}, s.currency, ${target}::text)`;

// What the goods in an order cost the business, when it says: the whole, or each product's (B348).
const cost = sql`coalesce(${num(prop("cost"))}, case when e.body->'properties'->'products'->0 ? 'cost' then (select case when bool_and(${num(sql`(i->>'cost')`)} is not null) then sum(${num(sql`(i->>'cost')`)} * coalesce(${num(sql`(i->>'quantity')`)}, 1)) end from jsonb_array_elements(e.body->'properties'->'products') i) end)`;

export const amount = sql`coalesce(${num(prop("value"))}, ${num(prop("revenue"))}, ${num(prop("total"))})`;

// The conversions, once each however many copies came (D8). A copy's amount and currency are taken
// together, as a page may show one currency and the server charge another. The best copy has both,
// then comes from a server. value is in the target currency at the rate of the day, or null when
// there is none. Both this and visits are worked out once each, as Postgres can't tell how many
// there will be and would work them out again for every row it joins. The copies are read before they
// are ranked, as sorting them with their whole events takes far more room.
export const sales = (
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

export type Kind = (typeof KINDS)[keyof typeof KINDS];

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
