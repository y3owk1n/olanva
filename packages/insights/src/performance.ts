// The numbers of Performance.
import { type Tx } from "@olanva/db";
import { type SQL, sql } from "drizzle-orm";
import { type Touch, channelOf, platformOf, siteOf } from "./channels.js";
import { credit, kept } from "./credit.js";
import { fromFile } from "./currency.js";
import { DAY, type Kind, NOT_KNOWN, gather, happened, iso, known, num, paidIn, person, who, within } from "./facts.js";
import { sitesOf } from "./sites.js";
import { costsOf, spendOf } from "./spend.js";
import { type Model, type Window, roomy } from "./window.js";
import type { Totals } from "./words.js";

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
  // The same time of day there, so an hour is neither missed nor counted twice where the clocks changed since.
  const [then_] = (
    await tx.execute<{ from: string; to: string }>(
      sql`select (${iso(w.from)} at time zone ${tz} - make_interval(days => ${back})) at time zone ${tz} as from, (${iso(w.to)} at time zone ${tz} - make_interval(days => ${back})) at time zone ${tz} as to`,
    )
  ).rows;
  const [before, until] = [new Date(then_!.from).getTime(), new Date(then_!.to).getTime()];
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
    ...(compare ? [{ past: true, from: before, to: until }] : []),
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
      from (select kind, at < ${iso(w.from)} as past, ${day(sql`at`)} as d, value, made, n from ol_sold where at >= ${iso(w.from)} or at < ${iso(until)}) s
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
      bought as (select at < ${iso(w.from)} as past, ${who} as person, ${day(sql`at`)} as d from ol_sold where kind = ${main} and n = 1 and person is not null and (at >= ${iso(w.from)} or at < ${iso(until)}) group by 1, 2, 3)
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
    const split = new Set(
      (
        await tx.execute<{ of: string }>(
          sql`select distinct concat_ws(chr(31), platform, campaign_id) as of from ad_splits where workspace_id = ${ws} and day between ${list[0]!}::date and ${list.at(-1)!}::date`,
        )
      ).rows.map((r) => r.of),
    );
    for (const c of spend.campaigns) c.split = split.has(`${c.platform}\u001f${c.id}`);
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

export type Brought = { orders: number; won: number; sales: number; made: number; fresh: number };

// paid says the link calls it an ad, so its platform's own sum has it already.
export type Tagged = Brought & { campaign: string; platform: string | null; paid: boolean };
