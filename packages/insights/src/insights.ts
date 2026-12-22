import { fromFile, reportingCurrency, type Reporting } from "./currency.js";
import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { events, profiles, sources, workspaces, type Tx } from "@fluxwren/db";
import { commerce } from "@fluxwren/spec";
import { cameBy, channelOf, platformOf, siteOf, type Touch } from "./channels.js";
import type { Spend, Totals } from "./words.js";

const DAY = 86_400_000;
// How many days a visit can earn what came after it (B247). A business takes longer to decide (B251).
const LOOKBACK = { shop: 30, leads: 90 };
const STEPS = { shop: ["Product Viewed", "Product Added", "Checkout Started", "Order Completed"], leads: ["Lead Created", "Lead Qualified", "Deal Won"] } as const;
// The CRM events that mean a lead is worth a salesperson's time. Salesforce converts, HubSpot qualifies.
export const QUALIFIED = ["Lead Qualified", "Lead Converted"];
export const WON = "Deal Won";
const NOT_KNOWN = "Not known";

export const iso = (ms: number) => sql`${new Date(ms).toISOString()}::timestamptz`;
// A number sent as a number or as text. Anything else is no value.
const num = (e: SQL) => sql`(case when ${e} ~ '^-?[0-9]{1,15}([.][0-9]+)?$' then (${e})::numeric end)`;
const prop = (k: string) => sql`(e.body->'properties'->>${sql.raw(`'${k}'`)})`;
// One person whichever device or id the event had, or null for someone who allowed no id.
export const person = sql`coalesce(p.merged_into::text, p.id::text, case when not e.ephemeral then e.anonymous_id end)`;
export const known = sql`left join profiles p on p.id = e.profile_id and p.workspace_id = e.workspace_id`;
const host = (url: SQL) => sql`regexp_replace(substring(${url} from '^https?://([^/:?#]+)'), '^www[.]', '')`;

// The page's address. Some libraries send its query apart, and leave its utm_ tags in it.
const address = sql`(coalesce(body->'context'->'page'->>'url', '') || coalesce(body->'context'->'page'->>'search', ''))`;
// Left encoded as in an address, and read by plainly, as Postgres would fail on a malformed one.
const utm = (field: string, tag: string) => sql`coalesce(replace(nullif(body->'context'->'campaign'->>${sql.raw(`'${field}'`)}, ''), '%', '%25'), replace(substring(${address} from ${sql.raw(`'[?&]utm_${tag}=([^&#]+)'`)}), '+', '%20'))`;

const decoded = (v: string | null) => {
  try {
    return v && decodeURIComponent(v);
  } catch {
    return v;
  }
};
const plainly = <T extends { source: string | null; medium: string | null }>(r: T): T => ({ ...r, source: decoded(r.source), medium: decoded(r.medium), ...("campaign" in r && { campaign: decoded(r.campaign as string | null) }) });

// The campaign or ad click an event's link came by, or null. A campaign is enough on its own, as the
// click id is only on the page the ad opened.
const arrival = sql`coalesce(nullif(concat_ws('|', ${utm("source", "source")}, ${utm("medium", "medium")}, ${utm("name", "campaign")}), ''), 'click ' || substring(${address} from '[?&](gclid|gbraid|wbraid|msclkid|fbclid|ttclid|li_fat_id|ScCid|epik)='))`;
// A visit is what someone does on the site until they are quiet for 30 minutes, or come again by
// another campaign, as someone does who leaves and is won back by an ad. Its first event
// that carries a page or a campaign says how it came, as an identify can be sent without either. The site's own address is not where someone came from.
export const visits = (ws: string, from: number, to: number) => sql`
  visits as materialized (
    select person, at, source, medium, campaign, click, host, (source is null and click is null and host is null) as direct from (
      select person, at, ${utm("source", "source")} as source, ${utm("medium", "medium")} as medium, ${utm("name", "campaign")} as campaign,
        substring(${address} from '[?&](gclid|gbraid|wbraid|msclkid|fbclid|ttclid|li_fat_id|ScCid|epik)=') as click,
        nullif(${host(sql`(body->'context'->'page'->>'referrer')`)}, coalesce(${host(sql`(body->'context'->'page'->>'url')`)}, '')) as host
      from (
        select distinct on (person, visit) person, min(at) over (partition by person, visit) as at, body from (
          select *, count(*) filter (where starts or (arrives is not null and said and arrives is distinct from held)) over (partition by person order by at, id) as visit from (
            select *, lag(latest) over (partition by person, spell order by at, id) as held from (
              select *, first_value(arrives) over (partition by person, spell, nth order by at, id) as latest from (
                select *, count(arrives) over (partition by person, spell order by at, id) as nth from (
                  select *, count(*) filter (where starts) over (partition by person order by at, id) as spell from (
                    select *, coalesce(at - lag(at) over w > interval '30 minutes', true) as starts, lag(says) over w as said from (
                      select ${person} as person, e.received_at as at, e.id, e.body, ${arrival} as arrives, (e.body->'context'->'page' is not null or e.body->'context'->'campaign' is not null) as says
                      from events e ${known}
                      join sources s on s.id = e.source_id and s.type = 'browser'
                      where e.workspace_id = ${ws} and e.received_at >= ${iso(from)} and e.received_at < ${iso(to)} and not e.ephemeral
                    ) a where person is not null window w as (partition by person order by at, id)
                  ) b
                ) c
              ) d
            ) f
          ) y
        ) z order by person, visit, (body->'context'->'page' is not null or body->'context'->'campaign' is not null) desc, z.at, id
      ) x
    ) v
  )`;

// When something happened. What an app or a file brings, or a till sends, can come long after, so its own time counts
// (B264). A site's or a server's counts when it arrives, as a clock out there may be wrong.
export const happened = sql`(case when (e.body->'context'->'connector' is not null or e.body->'context'->>'offline' in ('store', 'phone', 'other')) and e.body->>'timestamp' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$' then least((e.body->>'timestamp')::timestamptz, e.received_at) else e.received_at end)`;
// Nothing happens after it arrives, so the first check lets the index leave out the rest.
const within = (from: number, to: number) => sql`e.received_at >= ${iso(from)} and ${happened} >= ${iso(from)} and ${happened} < ${iso(to)}`;

// What an event was paid in: its own word, else what its source charges in, else what the workspace
// reports in (D39). A word no bank knows, such as RM, stays as it is, and is shown as having no rate.
const said = sql`nullif(upper(left(btrim(${prop("currency")}), 10)), '')`;
export const paidIn = (target: string | null) => sql`coalesce(${said}, s.currency, ${target}::text)`;
const amount = sql`coalesce(${num(prop("value"))}, ${num(prop("revenue"))}, ${num(prop("total"))})`;

// The conversions, once each however many copies came (D8). A copy's amount and currency are taken
// together, as a page may show one currency and the server charge another. The best copy has both,
// then comes from a server. value is in the target currency at the rate of the day, or null when
// there is none. Both this and visits are worked out once each, as Postgres can't tell how many
// there will be and would work them out again for every row it joins.
const sales = (ws: string, name: string | string[], from: number, to: number, target: string | null, as = "sales") => sql`
  ${sql.raw(as)} as materialized (
    select c.*, fw_convert(${ws}, c.paid, c.currency, ${target}, (c.at at time zone 'UTC')::date) as value from (
      select id, min(at) as at, max(person) as person, (array_agg(paid order by rank))[1] as paid, (array_agg(currency order by rank))[1] as currency, (array_agg(bare order by rank))[1] as bare from (
        select e.event_id as id, ${happened} as at, ${person} as person, ${amount} as paid, ${paidIn(target)} as currency, ${said} is null and s.currency is null as bare,
          row_number() over (partition by e.event_id order by ${amount} is null, ${said} is null, s.type = 'browser', e.id) as rank
        from events e join sources s on s.id = e.source_id ${known}
        where e.workspace_id = ${ws} and e.name in (${sql.join([name].flat().map((n) => sql`${n}`), sql`, `)}) and ${within(from, to)}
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
    where e.workspace_id = ${ws} and e.name = 'Order Refunded' order by e.event_id, ${amount} is null, ${said} is null, e.id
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
          fw_convert(${ws}, coalesce(r.amount, o.paid), case when r.amount is null then o.currency else r.currency end, ${target}, (coalesce(o.at, r.at) at time zone 'UTC')::date) as worth,
          fw_convert(${ws}, o.paid, o.currency, ${target}, (o.at at time zone 'UTC')::date) as full_
        from refunds r left join ordered o on o.order_id = r.order_id
      ) x
    ) y where at >= ${iso(from)} and at < ${iso(to)}
  )`;
// Sales with what was given back taken off. n is 1 for a sale and 0 for money given back, so orders
// are counted by adding it up.
const net = (ws: string, name: string | string[], from: number, to: number, target: string | null, taken: boolean) =>
  taken
    ? sql`${sales(ws, name, from, to, target, "sold")}, ${refunded(ws, from, to, target)}, sales as materialized (
        select id, at, at as bought, person, value, 1 as n from sold union all select id, at, bought, person, -worth, 0 from back)`
    : sql`${sales(ws, name, from, to, target, "sold")}, sales as (select id, at, at as bought, person, value, 1 as n from sold)`;

const pick = (model: Model) => (model === "last" ? sql`v.direct, v.at desc` : sql`v.at`);

// kind is the side shown. A workspace that sells both ways has two, and also is one it gets
// events for but does not show (B251).
export type Model = "last" | "first";
export type Window = { ws: string; conversion: string; kind: "shop" | "leads"; money: Reporting; views: ("shop" | "leads")[]; also: "shop" | "leads" | null; tz: string; days: number; from: number; to: number };

// view is the side asked for, taken only when the workspace has it.
export async function windowOf(tx: Tx, ws: string, q: { days: number; tz: string; view?: string | undefined }, now: number): Promise<Window> {
  const { days, tz } = q;
  const [w] = await tx.select({ kind: workspaces.kind }).from(workspaces).where(eq(workspaces.id, ws));
  // From the start of the first day where the viewer is, so each bar is a whole day.
  const [start] = (await tx.execute<{ at: string }>(sql`select ((date_trunc('day', ${iso(now)} at time zone ${tz}) - make_interval(days => ${days - 1})) at time zone ${tz}) as at`)).rows;
  const views: Window["views"] = w!.kind === "both" ? ["shop", "leads"] : [w!.kind];
  const kind = views.find((v) => v === q.view) ?? views[0]!;
  const hidden = w!.kind === "both" ? null : w!.kind === "shop" ? "leads" : "shop";
  const [seen] = hidden ? (await tx.execute(sql`select 1 from events where workspace_id = ${ws} and name in (${hidden === "leads" ? sql`'Lead Created', 'Deal Won'` : sql`'Order Completed'`}) and received_at > ${iso(now - 30 * DAY)} limit 1`)).rows : [];
  return { ws, tz, days, kind, money: await reportingCurrency(tx, ws), views, also: seen ? hidden : null, conversion: kind === "leads" ? "Lead Created" : "Order Completed", from: new Date(start!.at).getTime(), to: now };
}


export async function performance(tx: Tx, w: Window, model: Model) {
  const { ws, tz } = w;
  const before = w.from - w.days * DAY;
  const [first] = (await tx.execute<{ at: string | null }>(sql`select min(received_at) as at from events where workspace_id = ${ws}`)).rows;
  const since = first?.at ? new Date(first.at) : null;
  // Compared only when events go back that far, and up to the same moment (B246).
  const compare = since !== null && since.getTime() <= before + DAY;
  const day = (at: SQL, shift = 0) => sql`to_char((${at} + make_interval(days => ${shift})) at time zone ${tz}, 'YYYY-MM-DD')`;

  const leads = w.kind === "leads";
  // Money comes with the order, or for leads with the deal the CRM closed.
  const paid = leads ? WON : w.conversion;
  const { currency } = w.money;
  const money = sql`coalesce(sum(value), 0)::float8`;
  // What was paid in each currency, and what of it no rate is known for (D39).
  const paidRows = (
    await tx.execute<{ currency: string | null; orders: number; amount: number; value: number | null; bare: number; blank: number }>(sql`with ${sales(ws, paid, w.from, w.to, currency)}
      select currency, count(*) filter (where paid is not null)::int as orders, coalesce(sum(paid), 0)::float8 as amount, sum(value)::float8 as value, count(*) filter (where bare and paid is not null)::int as bare, count(*) filter (where paid is null)::int as blank
      from sales group by 1 order by 2 desc, 1`)
  ).rows;

  const none: Totals = { sales: 0, orders: 0, visitors: 0, buyers: 0, qualified: 0, won: 0, spend: 0 };
  const at_ = (days: Map<string, Totals>, d: string) => days.get(d) ?? days.set(d, { ...none }).get(d)!;
  let returned = { n: 0, worth: 0 };
  const span = async (from: number, to: number, shift: number) => {
    const byDay = new Map<string, typeof none>();
    const at = (d: string) => at_(byDay, d);
    const daily = async (name: string | string[]) => (await tx.execute<{ d: string; sales: number; n: number }>(sql`with ${net(ws, name, from, to, currency, name === w.conversion && !leads)} select ${day(sql`at`, shift)} as d, ${money} as sales, sum(n)::int as n from sales group by 1`)).rows;
    for (const r of await daily(w.conversion)) Object.assign(at(r.d), { orders: r.n, ...(!leads && { sales: r.sales }) });
    if (leads) {
      for (const r of await daily(WON)) Object.assign(at(r.d), { won: r.n, sales: r.sales });
      for (const r of await daily(QUALIFIED)) at(r.d).qualified = r.n;
    }
    for (const r of (await tx.execute<{ d: string; n: number }>(sql`with ${visits(ws, from, to)} select ${day(sql`at`, shift)} as d, count(distinct person)::int as n from visits group by 1`)).rows) at(r.d).visitors = r.n;
    // Who bought the day they came, for the share of a day's visitors who did.
    for (const r of (await tx.execute<{ d: string; n: number }>(sql`with ${sales(ws, w.conversion, from, to, currency)}, ${visits(ws, from, to)}, came as (select distinct person, ${day(sql`at`, shift)} as d from visits)
      select c.d, count(distinct s.person)::int as n from sales s join came c on c.person = s.person and c.d = ${day(sql`s.at`, shift)} group by 1`)).rows) at(r.d).buyers = r.n;
    const [t] = (
      await tx.execute<Totals>(sql`with ${sales(ws, w.conversion, from, to, currency)}, ${sales(ws, WON, from, to, currency, "won")}, ${sales(ws, QUALIFIED, from, to, currency, "qualified")}, ${visits(ws, from, to)}
        select (select ${money} from ${sql.raw(leads ? "won" : "sales")}) as sales, (select count(*)::int from won) as won, (select count(*)::int from qualified) as qualified, (select count(*)::int from sales) as orders, (select count(distinct person)::int from visits) as visitors,
          (select count(distinct s.person)::int from sales s where s.person in (select person from visits)) as buyers`)
    ).rows;
    if (!leads) {
      const [off] = (await tx.execute<{ n: number; worth: number }>(sql`with ${refunded(ws, from, to, currency)} select count(*)::int as n, coalesce(sum(worth), 0)::float8 as worth from back where worth > 0`)).rows;
      t!.sales -= off!.worth;
      if (from === w.from) returned = off!;
    }
    return { byDay, totals: t! };
  };
  const now = await span(w.from, w.to, 0);
  const then = compare ? await span(before, w.to - w.days * DAY, w.days) : undefined;
  const list = Array.from({ length: w.days }, (_, i) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(w.from + i * DAY + DAY / 2)));

  // Where each sale came from, and who came by each channel (B247). A lead's later stages belong
  // to what brought them before they became one (B251).
  type Raw = Touch & { campaign: string | null };
  type Earned = Raw & { found: boolean; n: number; sales: number };
  const look = LOOKBACK[w.kind];
  const earned = async (name: string | string[]) =>
    (
      await tx.execute<Earned>(sql`
        with ${net(ws, name, w.from, w.to, currency, name === w.conversion && !leads)}, ${visits(ws, (name === w.conversion && !leads && returned.n ? Math.min(w.from, w.to - 90 * DAY) : w.from) - look * DAY, w.to)},
        firsts as (select ${person} as person, min(${happened}) as at from events e ${known} where e.workspace_id = ${ws} and e.name = ${w.conversion} and ${leads}::boolean group by 1),
        anchored as (select s.*, least(s.bought, coalesce(f.at, s.bought)) as anchor from sales s left join firsts f on f.person = s.person),
        earned as (
          select distinct on (s.id) s.id, s.value, s.n, v.person is not null as found, v.source, v.medium, v.campaign, v.click, v.host
          from anchored s left join visits v on v.person = s.person and v.at <= s.anchor + interval '1 minute' and v.at > s.anchor - make_interval(days => ${look}::int)
          order by s.id, ${pick(model)}
        )
        select found, source, medium, campaign, click, host, sum(n)::int as n, ${money} as sales from earned group by 1, 2, 3, 4, 5, 6`)
    ).rows.map(plainly);
  const people = (await tx.execute<Raw & { people: string[] }>(sql`with ${visits(ws, w.from, w.to)} select source, medium, campaign, click, host, array_agg(distinct person) as people from visits group by 1, 2, 3, 4, 5`)).rows.map(plainly);
  type Row = { people: Set<string>; orders: number; qualified: number; won: number; sales: number };
  const blank = (): Row => ({ people: new Set(), orders: 0, qualified: 0, won: 0, sales: 0 });
  const channels = new Map<string, Row>();
  const campaigns = new Map<string, Row & { campaign: string; channel: string }>();
  const channel = (c: string) => channels.get(c) ?? channels.set(c, blank()).get(c)!;
  const campaign = (name: string, c: string) => campaigns.get(`${c}\n${name}`) ?? campaigns.set(`${c}\n${name}`, { campaign: name, channel: c, ...blank() }).get(`${c}\n${name}`)!;
  // The same by whose ad it was, as one name often runs on several platforms at once.
  const tagged = new Map<string, Tagged>();
  const tag = (name: string, r: Touch) => {
    const [ads, site] = [platformOf(r), siteOf(r)];
    const key = `${ads}\n${site}\n${name}`;
    return tagged.get(key) ?? tagged.set(key, { campaign: name, platform: ads ?? site, paid: ads !== null, orders: 0, won: 0, sales: 0 }).get(key)!;
  };
  const platforms = new Map<string, Row>();
  const platform = (p: string) => platforms.get(p) ?? platforms.set(p, blank()).get(p)!;
  const credit = async (name: string | string[], key: "orders" | "qualified" | "won", pays: boolean) => {
    for (const r of await earned(name)) {
      const c = r.found ? channelOf(r) : NOT_KNOWN;
      const ads = r.found ? platformOf(r) : null;
      for (const x of [channel(c), ...(r.found && r.campaign ? [campaign(r.campaign, c)] : []), ...(ads ? [platform(ads)] : [])]) {
        x[key] += r.n;
        if (pays) x.sales += r.sales;
      }
      if (r.found && r.campaign) {
        const x = tag(r.campaign, r);
        if (key !== "qualified") x[key] += r.n;
        if (pays) x.sales += r.sales;
      }
    }
  };
  await credit(w.conversion, "orders", !leads);
  if (leads) {
    await credit(QUALIFIED, "qualified", false);
    await credit(WON, "won", true);
  }
  for (const r of people) for (const x of [channel(channelOf(r)), ...(r.campaign ? [campaign(r.campaign, channelOf(r))] : [])]) for (const p of r.people) x.people.add(p);
  for (const r of people) if (r.campaign) tag(r.campaign, r);
  const ranked = <T extends Row>(xs: T[]) => xs.sort((a, b) => b.sales - a.sales || b.orders - a.orders || b.people.size - a.people.size).map(({ people: ps, ...x }) => ({ ...x, visitors: ps.size }));

  // What sold. A product's name can be on the order or only on the pages that showed it.
  const products = leads ? [] : (
    await tx.execute<{ id: string; name: string | null; units: number; sales: number }>(sql`
      with bought as (
        select distinct on (e.event_id) e.event_id, ${paidIn(currency)} as currency, (${happened} at time zone 'UTC')::date as day,
          case when jsonb_typeof(e.body->'properties'->'products') = 'array' then e.body->'properties'->'products' else jsonb_build_array(e.body->'properties') end as items
        from events e join sources s on s.id = e.source_id where e.workspace_id = ${ws} and e.name = ${w.conversion} and ${within(w.from, w.to)}
        order by e.event_id, jsonb_typeof(e.body->'properties'->'products') nulls last, s.type = 'browser', e.id
      ), items as (
        select coalesce(i->>'product_id', i->>'sku', i->>'id') as id, i->>'name' as name, coalesce(${num(sql`(i->>'quantity')`)}, 1) as units, fw_convert(${ws}, ${num(sql`(i->>'price')`)}, currency, ${currency}, day) as price
        from bought, jsonb_array_elements(items) i
      )
      select id, max(name) as name, sum(units)::float8 as units, coalesce(sum(units * price), 0)::float8 as sales from items where id is not null group by id order by 4 desc, 3 desc, 1 limit 8`)
  ).rows;

  // B257: what the ads cost on these days, by the ad accounts' own days.
  const local = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at));
  const costs = async (from: string, to: string) =>
    (await tx.execute<{ day: string; id: string; platform: string; campaign: string; channel: string; currency: string; amount: number; spend: number | null; clicks: number }>(sql`
      select a.day::text as day, a.campaign_id as id, a.platform, (array_agg(a.campaign order by a.day desc))[1] as campaign, (array_agg(a.channel order by a.day desc))[1] as channel, a.currency, sum(a.spend)::float8 as amount, fw_convert(${ws}, sum(a.spend)::numeric, a.currency, ${currency}, a.day)::float8 as spend, sum(a.clicks)::int as clicks
      from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and a.day >= ${from}::date and a.day <= ${to}::date
        and not (${fromFile} and exists (select 1 from ad_costs b join sources t on t.id = b.source_id where b.workspace_id = a.workspace_id and b.platform = a.platform and b.day = a.day and t.module <> 'csv'))
      group by a.day, a.campaign_id, a.platform, a.currency`)).rows;
  // A platform only files tell of, whose last cost is days before the period's end. Its sales go on
  // counting, so what it gave back would look better than it is (B272).
  const ended = (await tx.execute<{ platform: string; day: string }>(sql`
    select a.platform, max(a.day)::text as day from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and a.platform <> 'other' group by 1
    having bool_and(${fromFile}) and max(a.day) >= ${list[0]!}::date and max(a.day) < ${list.at(-1)!}::date - 2 order by 1`)).rows;
  const paidNow = await costs(list[0]!, list.at(-1)!);
  const paidThen = then ? await costs(local(before + DAY / 2), local(w.from - DAY / 2)) : [];
  // What the other side of the business got from each campaign, by name.
  const other_ = new Set(w.views.length > 1 && paidNow.length ? (await earned(leads ? "Order Completed" : ["Lead Created", WON])).flatMap((r) => (r.campaign ? [r.campaign] : [])) : []);
  const { spend, mine } = spendOf(paidNow, then ? paidThen : null, currency, platforms, [...tagged.values()], other_);
  if (spend) {
    spend.ended = ended;
    now.totals.spend = spend.total;
    if (then) then.totals.spend = spend.previous ?? 0;
    for (const c of paidNow) if (mine(c)) at_(now.byDay, c.day).spend += c.spend!;
    for (const c of paidThen) if (then && mine(c)) at_(then.byDay, local(Date.parse(`${c.day}T12:00:00Z`) + w.days * DAY)).spend += c.spend!;
  }

  return {
    since,
    days: w.days,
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
    paid: paidRows.filter((r) => r.orders && r.currency).map(({ currency: c, orders, amount, value }) => ({ currency: c!, orders, amount, value })),
    bare: paidRows.reduce((n, r) => n + r.bare, 0),
    blank: paidRows.reduce((n, r) => n + r.blank, 0),
    // Given back on these days, and off the sales above (B269).
    refunds: { count: returned.n, amount: returned.worth },
    totals: now.totals,
    previous: then?.totals ?? null,
    series: list.map((d) => ({ day: d, ...(now.byDay.get(d) ?? none), previous: then ? (then.byDay.get(d) ?? none) : null })),
    channels: ranked([...channels].map(([name, x]) => ({ channel: name, ...x }))),
    campaigns: ranked([...campaigns.values()]).slice(0, 8),
    products,
    spend,
  };
}

type Brought = { orders: number; won: number; sales: number };
// paid says the link calls it an ad, so its platform's own sum has it already.
type Tagged = Brought & { campaign: string; platform: string | null; paid: boolean };
type Cost = { id: string; platform: string; campaign: string; channel: string; currency: string; amount: number; spend: number | null; clicks: number };
const keyOf = (c: Cost) => `${c.platform}\n${c.id}`;
// A campaign's name as a link and an ad account might each write it.
const plain = (n: string) => n.toLowerCase().replace(/[\s_+-]+/g, " ").trim();

// Each ad campaign next to the sales that carry its name, or its id, on their link, and came by its
// own platform when the link says which (B271). A cost no rate is known for is named apart (D39).
// mine says which costs the total holds.
function spendOf(costs: Cost[], before: Cost[] | null, currency: string | null, platforms: Map<string, Brought>, campaigns: Tagged[], other: Set<string>): { spend: Spend | null; mine: (c: Cost) => boolean } {
  const left = new Map<string, number>();
  for (const c of costs) if (c.spend === null) left.set(c.currency, (left.get(c.currency) ?? 0) + c.amount);
  if (!currency || !costs.some((c) => c.amount)) return { spend: null, mine: () => false };
  const rows = new Map<string, Spend["campaigns"][number] & { names: Set<string> }>();
  for (const c of costs) {
    if (c.spend === null) continue;
    const key = keyOf(c);
    const x = rows.get(key) ?? rows.set(key, { campaign: c.campaign, platform: c.platform, channel: c.channel, spend: 0, clicks: 0, matched: false, orders: 0, won: 0, sales: 0, names: new Set([c.id]) }).get(key)!;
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
    const x = c.platform ? (named.find((r) => r.platform === c.platform) ?? named.find((r) => r.platform === "other")) : (named.find((r) => r.platform === "other") ?? (named.length === 1 ? named[0] : undefined));
    if (!x) continue;
    if (!c.paid || !costly.has(c.platform!)) beside.push(c);
    x.matched = true;
    x.orders += c.orders;
    x.won += c.won;
    x.sales += c.sales;
  }
  const away = new Map([...rows].filter(([, x]) => !x.orders && !x.won && [...other].some((c) => names(x, c))));
  for (const id of away.keys()) rows.delete(id);
  const mine = (c: Cost) => c.spend !== null && !away.has(keyOf(c));
  const paid = [...[...new Set(costs.filter(mine).map((c) => c.platform))].flatMap((p) => platforms.get(p) ?? []), ...beside];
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
      ended: [],
      elsewhere: away.size ? { campaigns: [...away.values()].map((x) => x.campaign), spend: add([...away.values()]) } : null,
      campaigns: [...rows.values()].sort((a, b) => b.spend - a.spend).slice(0, 12).map(({ names: _, ...x }) => x),
    },
  };
}

// A workspace's usual steps. A stage its CRM never sends is left out, and one CRM converts a lead
// where another qualifies it.
export async function usual(tx: Tx, w: Window): Promise<string[]> {
  if (w.kind === "shop") return [...STEPS.shop];
  const sent = new Set((await tx.execute<{ name: string }>(sql`select distinct name from events where workspace_id = ${w.ws} and name in ('Lead Qualified', 'Lead Converted', 'Deal Won')`)).rows.map((r) => r.name));
  return STEPS.leads.flatMap((s, i) => (i === 0 || sent.has(s) ? [s] : s === "Lead Qualified" && sent.has("Lead Converted") ? ["Lead Converted"] : []));
}

// B248: how far each visitor got, by the channel that brought them.
export async function journeys(tx: Tx, w: Window, model: Model, steps: string[]) {
  const { ws } = w;
  const at = sql.join(steps.map((s, i) => sql`when ${s} then ${i + 1}::int`), sql` `);
  const names = sql.join(steps.map((s) => sql`${s}`), sql`, `);
  const rows = (
    await tx.execute<Touch & { reached: number; n: number }>(sql`
      with ${visits(ws, w.from, w.to)},
      came as (select distinct on (person) person, source, medium, click, host from visits v order by person, ${pick(model)}),
      did as (
        select ${person} as person, max(case e.name ${at} end) as reached
        from events e ${known}
        where e.workspace_id = ${ws} and e.name in (${names}) and ${within(w.from, w.to)} and not e.ephemeral
        group by 1
      )
      select source, medium, click, host, coalesce(reached, 0) as reached, count(*)::int as n from came left join did using (person) group by 1, 2, 3, 4, 5`)
  ).rows.map(plainly);
  // reached[i] is how many got to step i or past it. The first is everyone who came.
  const channels = new Map<string, number[]>();
  for (const r of rows) {
    const c = channelOf(r);
    const x = channels.get(c) ?? channels.set(c, Array(steps.length + 1).fill(0)).get(c)!;
    for (let i = 0; i <= r.reached; i++) x[i]! += r.n;
  }
  const list = [...channels].map(([channel, reached]) => ({ channel, reached })).sort((a, b) => b.reached[0]! - a.reached[0]!);

  // For the people who bought, or for leads got in touch: which visit it was, and how long after
  // the first.
  const last = w.kind === "leads" ? steps[0]! : steps.at(-1)!;
  const took = (
    await tx.execute<{ visit: number; n: number; days: number }>(sql`
      with ${visits(ws, w.from - LOOKBACK[w.kind] * DAY, w.to)}, ${sales(ws, last, w.from, w.to, w.money.currency)},
      firsts as (select person, min(at) as at from sales where person is not null group by 1),
      counted as (select f.person, count(*)::int as visit, extract(epoch from (max(f.at) - min(v.at))) / 86400 as days from firsts f join visits v on v.person = f.person and v.at <= f.at + interval '1 minute' group by 1)
      select least(visit, 5) as visit, count(*)::int as n, percentile_cont(0.5) within group (order by days)::float8 as days from counted group by 1 order by 1`)
  ).rows;
  // The usual days from one step to the next, for those who took both (B251).
  const firsts = sql.join(steps.map((s, i) => sql`min(${happened}) filter (where e.name = ${s}) as ${sql.raw(`s${i}`)}`), sql`, `);
  const waits = steps.slice(1).map((_, i) => `percentile_cont(0.5) within group (order by extract(epoch from (s${i + 1} - s${i})) / 86400) filter (where s${i + 1} >= s${i})::float8 as w${i}`).join(", ");
  const [pace] = waits
    ? (await tx.execute<Record<string, number | null>>(sql`with t as (select ${person} as person, ${firsts} from events e ${known} where e.workspace_id = ${ws} and e.name in (${names}) and e.received_at < ${iso(w.to)} group by 1 having max(e.received_at) >= ${iso(w.from)}) select ${sql.raw(waits)} from t where person is not null`)).rows
    : [];
  return {
    days: w.days,
    kind: w.kind,
    views: w.views,
    model,
    steps,
    reached: Array.from({ length: steps.length + 1 }, (_, i) => list.reduce((n, c) => n + c.reached[i]!, 0)),
    channels: list,
    took: Array.from({ length: 5 }, (_, i) => ({ visit: i + 1, people: took.find((t) => t.visit === i + 1)?.n ?? 0, days: took.find((t) => t.visit === i + 1)?.days ?? null })),
    pace: steps.slice(1).map((_, i) => pace?.[`w${i}`] ?? null),
  };
}

const KEPT = 400;
const QUIET = 30 * 60_000;
type Body = { properties?: Record<string, unknown>; context?: { campaign?: Record<string, string>; page?: { url?: string; search?: string; referrer?: string } } };
// A page by its title, else its path.
const pageOf = (b: Body): string | null => {
  const [title, path] = [b.properties?.["title"] ?? (b.context?.page as { title?: unknown } | undefined)?.title, b.properties?.["path"]];
  return typeof title === "string" && title ? title : typeof path === "string" && path ? path : null;
};
// B249: a person's events as visits, newest first. An event from the shop's server joins the
// visit it happened in, or stands alone.
export async function story(tx: Tx, ws: string, id: string) {
  const e = alias(events, "e");
  const [p] = await tx.select().from(profiles).where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
  if (!p) return null;
  const root = p.mergedInto ?? p.id;
  const all = await tx.select({ id: profiles.id }).from(profiles).where(and(eq(profiles.workspaceId, ws), or(eq(profiles.id, root), eq(profiles.mergedInto, root))));
  const rows = await tx
    .select({ eventId: e.eventId, at: sql<string>`${happened}`, type: e.type, name: e.name, body: e.body, source: sources.name, from: sources.type, module: sources.module })
    .from(e)
    .innerJoin(sources, eq(sources.id, e.sourceId))
    .where(and(eq(e.workspaceId, ws), inArray(e.profileId, all.map((x) => x.id))))
    .orderBy(desc(sql`${happened}`), desc(e.id))
    .limit(KEPT);
  // A product seen once with its name keeps it wherever only its id is given.
  const names = new Map<string, string>();
  for (const r of rows) for (const x of commerce((r.body as Body).properties).products) if (x.name) names.set(x.id, x.name);

  type Did = { eventId: string; at: Date; type: string; name: string | null; products: { id: string; name: string | null }[]; value: number | null; currency: string | null; page: string | null };
  // place is where something off the site was, or the app that told of it.
  type Visit = { at: Date; until: Date; channel: string | null; campaign: string | null; source: string; place: string | null; did: Did[] };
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
    const place = context?.offline ?? (r.module === "csv" ? "file" : r.from === "connector" ? (context?.connector?.title ?? r.source) : null);
    const came = r.from === "browser" ? cameBy(body.context) : undefined;
    // Won back by another campaign, it is another visit, as Performance counts it.
    const back = !!visit && !!came?.by && landed.has(visit) && came.by !== by;
    // What happened in a store is no part of a visit to the site.
    if (!visit || back || r.at.getTime() - visit.until.getTime() > QUIET || (place !== visit.place && !!(context?.offline || r.module === "csv" || visit.place))) out.push((visit = { at: r.at, until: r.at, channel: null, campaign: null, source: r.source, place, did: [] })), (by = null);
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
    visit.did.push({ eventId: r.eventId, at: r.at, type: r.type, name: r.name, products: bought.products.map((x) => ({ id: x.id, name: names.get(x.id) ?? null })), value: r.type === "track" ? (bought.value ?? null) : null, currency: bought.currency ?? null, page: r.type === "page" ? pageOf(body) : null });
  }
  return { visits: out.reverse(), more: rows.length === KEPT };
}
