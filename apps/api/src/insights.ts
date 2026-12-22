import { and, desc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { events, profiles, sources, workspaces, type Tx } from "@fluxwren/db";
import { commerce } from "@fluxwren/spec";
import { channelOf, type Touch } from "./channels.js";
import { ApiError, type ApiDeps, type Env } from "./context.js";

const DAY = 86_400_000;
// How long a visit can earn the sale after it (B247).
const LOOKBACK = 30 * DAY;
const DAYS = [7, 30, 90];
const STEPS = { shop: ["Product Viewed", "Product Added", "Checkout Started", "Order Completed"], leads: ["Lead Created"] } as const;
const NOT_KNOWN = "Not known";

const iso = (ms: number) => sql`${new Date(ms).toISOString()}::timestamptz`;
// A number sent as a number or as text. Anything else is no value.
const num = (e: SQL) => sql`(case when ${e} ~ '^-?[0-9]{1,15}([.][0-9]+)?$' then (${e})::numeric end)`;
const prop = (k: string) => sql`(e.body->'properties'->>${sql.raw(`'${k}'`)})`;
// One person whichever device or id the event had, or null for someone who allowed no id.
const person = sql`coalesce(p.merged_into::text, p.id::text, case when not e.ephemeral then e.anonymous_id end)`;
const known = sql`left join profiles p on p.id = e.profile_id and p.workspace_id = e.workspace_id`;
const host = (url: SQL) => sql`regexp_replace(substring(${url} from '^https?://([^/:?#]+)'), '^www[.]', '')`;

// The page's address. Some libraries send its query apart, and leave its utm_ tags in it.
const address = sql`(coalesce(body->'context'->'page'->>'url', '') || coalesce(body->'context'->'page'->>'search', ''))`;
const utm = (field: string, tag: string) => sql`coalesce(nullif(body->'context'->'campaign'->>${sql.raw(`'${field}'`)}, ''), replace(replace(substring(${address} from ${sql.raw(`'[?&]utm_${tag}=([^&#]+)'`)}), '+', ' '), '%20', ' '))`;

// A visit is what someone does on the site until they are quiet for 30 minutes. Its first event
// says how it came. The site's own address is not where someone came from.
const visits = (ws: string, from: number, to: number) => sql`
  visits as (
    select person, at, source, medium, campaign, click, host, (source is null and click is null and host is null) as direct from (
      select person, at, ${utm("source", "source")} as source, ${utm("medium", "medium")} as medium, ${utm("name", "campaign")} as campaign,
        substring(${address} from '[?&](gclid|gbraid|wbraid|msclkid|fbclid|ttclid|li_fat_id|ScCid|epik)=') as click,
        nullif(${host(sql`(body->'context'->'page'->>'referrer')`)}, coalesce(${host(sql`(body->'context'->'page'->>'url')`)}, '')) as host
      from (
        select ${person} as person, e.received_at as at, e.body, lag(e.received_at) over (partition by ${person} order by e.received_at, e.id) as before
        from events e ${known}
        join sources s on s.id = e.source_id and s.type = 'browser'
        where e.workspace_id = ${ws} and e.received_at >= ${iso(from)} and e.received_at < ${iso(to)} and not e.ephemeral
      ) x where person is not null and (before is null or at - before > interval '30 minutes')
    ) v
  )`;

// The conversions, once each however many copies came (D8).
const sales = (ws: string, name: string, from: number, to: number) => sql`
  sales as (
    select e.event_id as id, min(e.received_at) as at, max(${person}) as person,
      max(coalesce(${num(prop("value"))}, ${num(prop("revenue"))}, ${num(prop("total"))})) as value,
      upper(max(${prop("currency")})) as currency
    from events e ${known}
    where e.workspace_id = ${ws} and e.name = ${name} and e.received_at >= ${iso(from)} and e.received_at < ${iso(to)}
    group by e.event_id
  )`;

const pick = (model: "last" | "first") => (model === "last" ? sql`v.direct, v.at desc` : sql`v.at`);

type Window = { ws: string; conversion: string; kind: "shop" | "leads"; tz: string; days: number; from: number; to: number };

async function windowOf(tx: Tx, ws: string, q: Record<string, string | undefined>, now: number): Promise<Window> {
  const days = Number(q["days"] ?? 30);
  if (!DAYS.includes(days)) throw new ApiError(400, "days is 7, 30 or 90");
  const tz = q["tz"] ?? "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    throw new ApiError(400, `${tz} is not a time zone`);
  }
  const [w] = await tx.select({ kind: workspaces.kind }).from(workspaces).where(eq(workspaces.id, ws));
  // From the start of the first day where the viewer is, so each bar is a whole day.
  const [start] = (await tx.execute<{ at: string }>(sql`select ((date_trunc('day', ${iso(now)} at time zone ${tz}) - make_interval(days => ${days - 1})) at time zone ${tz}) as at`)).rows;
  return { ws, tz, days, kind: w!.kind, conversion: w!.kind === "leads" ? "Lead Created" : "Order Completed", from: new Date(start!.at).getTime(), to: now };
}

type Totals = { sales: number; orders: number; visitors: number; buyers: number };

async function performance(tx: Tx, w: Window, model: "last" | "first") {
  const { ws, tz } = w;
  const before = w.from - w.days * DAY;
  const [first] = (await tx.execute<{ at: string | null }>(sql`select min(received_at) as at from events where workspace_id = ${ws}`)).rows;
  const since = first?.at ? new Date(first.at) : null;
  // Compared only when events go back that far, and up to the same moment (B246).
  const compare = since !== null && since.getTime() <= before + DAY;
  const day = (at: SQL, shift = 0) => sql`to_char((${at} + make_interval(days => ${shift})) at time zone ${tz}, 'YYYY-MM-DD')`;

  const rows = (await tx.execute<{ currency: string | null; n: number }>(sql`with ${sales(ws, w.conversion, before, w.to)} select currency, count(*)::int as n from sales where value is not null group by 1 order by 2 desc, 1`)).rows;
  const currency = rows.find((r) => r.currency)?.currency ?? null;
  const other = rows.filter((r) => r.currency && r.currency !== currency).map((r) => ({ currency: r.currency!, orders: r.n }));
  const money = sql`coalesce(sum(value) filter (where currency is null or currency = ${currency}), 0)::float8`;

  const none: Totals = { sales: 0, orders: 0, visitors: 0, buyers: 0 };
  const span = async (from: number, to: number, shift: number) => {
    const byDay = new Map<string, typeof none>();
    const at = (d: string) => byDay.get(d) ?? byDay.set(d, { ...none }).get(d)!;
    for (const r of (await tx.execute<{ d: string; sales: number; orders: number }>(sql`with ${sales(ws, w.conversion, from, to)} select ${day(sql`at`, shift)} as d, ${money} as sales, count(*)::int as orders from sales group by 1`)).rows) Object.assign(at(r.d), { sales: r.sales, orders: r.orders });
    for (const r of (await tx.execute<{ d: string; n: number }>(sql`with ${visits(ws, from, to)} select ${day(sql`at`, shift)} as d, count(distinct person)::int as n from visits group by 1`)).rows) at(r.d).visitors = r.n;
    // Who bought the day they came, for the share of a day's visitors who did.
    for (const r of (await tx.execute<{ d: string; n: number }>(sql`with ${sales(ws, w.conversion, from, to)}, ${visits(ws, from, to)}, came as (select distinct person, ${day(sql`at`, shift)} as d from visits)
      select c.d, count(distinct s.person)::int as n from sales s join came c on c.person = s.person and c.d = ${day(sql`s.at`, shift)} group by 1`)).rows) at(r.d).buyers = r.n;
    const [t] = (
      await tx.execute<Totals>(sql`with ${sales(ws, w.conversion, from, to)}, ${visits(ws, from, to)}
        select (select ${money} from sales) as sales, (select count(*)::int from sales) as orders, (select count(distinct person)::int from visits) as visitors,
          (select count(distinct s.person)::int from sales s where s.person in (select person from visits)) as buyers`)
    ).rows;
    return { byDay, totals: t! };
  };
  const now = await span(w.from, w.to, 0);
  const then = compare ? await span(before, w.to - w.days * DAY, w.days) : undefined;
  const list = Array.from({ length: w.days }, (_, i) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(w.from + i * DAY + DAY / 2)));

  // Where each sale came from, and who came by each channel (B247).
  type Raw = Touch & { campaign: string | null };
  const came = (
    await tx.execute<Raw & { found: boolean; orders: number; sales: number }>(sql`
      with ${sales(ws, w.conversion, w.from, w.to)}, ${visits(ws, w.from - LOOKBACK, w.to)},
      earned as (
        select distinct on (s.id) s.id, s.value, s.currency, v.person is not null as found, v.source, v.medium, v.campaign, v.click, v.host
        from sales s left join visits v on v.person = s.person and v.at <= s.at + interval '1 minute' and v.at > s.at - interval '30 days'
        order by s.id, ${pick(model)}
      )
      select found, source, medium, campaign, click, host, count(*)::int as orders, ${money} as sales from earned group by 1, 2, 3, 4, 5, 6`)
  ).rows;
  const people = (await tx.execute<Raw & { people: string[] }>(sql`with ${visits(ws, w.from, w.to)} select source, medium, campaign, click, host, array_agg(distinct person) as people from visits group by 1, 2, 3, 4, 5`)).rows;
  const channels = new Map<string, { people: Set<string>; orders: number; sales: number }>();
  const campaigns = new Map<string, { campaign: string; channel: string; people: Set<string>; orders: number; sales: number }>();
  const channel = (c: string) => channels.get(c) ?? channels.set(c, { people: new Set(), orders: 0, sales: 0 }).get(c)!;
  const campaign = (name: string, c: string) => campaigns.get(`${c}\n${name}`) ?? campaigns.set(`${c}\n${name}`, { campaign: name, channel: c, people: new Set(), orders: 0, sales: 0 }).get(`${c}\n${name}`)!;
  for (const r of came) {
    const c = r.found ? channelOf(r) : NOT_KNOWN;
    for (const x of [channel(c), ...(r.found && r.campaign ? [campaign(r.campaign, c)] : [])]) {
      x.orders += r.orders;
      x.sales += r.sales;
    }
  }
  for (const r of people) for (const x of [channel(channelOf(r)), ...(r.campaign ? [campaign(r.campaign, channelOf(r))] : [])]) for (const p of r.people) x.people.add(p);
  const ranked = <T extends { people: Set<string>; orders: number; sales: number }>(xs: T[]) =>
    xs.sort((a, b) => b.sales - a.sales || b.orders - a.orders || b.people.size - a.people.size).map(({ people: ps, ...x }) => ({ ...x, visitors: ps.size }));

  // What sold. A product's name can be on the order or only on the pages that showed it.
  const products = (
    await tx.execute<{ id: string; name: string | null; units: number; sales: number }>(sql`
      with bought as (
        select distinct on (e.event_id) e.event_id, upper(${prop("currency")}) as currency,
          case when jsonb_typeof(e.body->'properties'->'products') = 'array' then e.body->'properties'->'products' else jsonb_build_array(e.body->'properties') end as items
        from events e where e.workspace_id = ${ws} and e.name = ${w.conversion} and e.received_at >= ${iso(w.from)} and e.received_at < ${iso(w.to)}
        order by e.event_id, jsonb_typeof(e.body->'properties'->'products') nulls last
      ), items as (
        select coalesce(i->>'product_id', i->>'sku', i->>'id') as id, i->>'name' as name, coalesce(${num(sql`(i->>'quantity')`)}, 1) as units, ${num(sql`(i->>'price')`)} as price
        from bought, jsonb_array_elements(items) i where currency is null or currency = ${currency}
      )
      select id, max(name) as name, sum(units)::float8 as units, coalesce(sum(units * price), 0)::float8 as sales from items where id is not null group by id order by 4 desc, 3 desc, 1 limit 8`)
  ).rows;

  return {
    since,
    days: w.days,
    kind: w.kind,
    conversion: w.conversion,
    model,
    currency,
    other,
    totals: now.totals,
    previous: then?.totals ?? null,
    series: list.map((d) => ({ day: d, ...(now.byDay.get(d) ?? none), previous: then ? (then.byDay.get(d) ?? none) : null })),
    channels: ranked([...channels].map(([name, x]) => ({ channel: name, ...x }))),
    campaigns: ranked([...campaigns.values()]).slice(0, 8),
    products,
  };
}

// B248: how far each visitor got, by the channel that brought them.
async function journeys(tx: Tx, w: Window, model: "last" | "first", steps: string[]) {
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
        where e.workspace_id = ${ws} and e.name in (${names}) and e.received_at >= ${iso(w.from)} and e.received_at < ${iso(w.to)} and not e.ephemeral
        group by 1
      )
      select source, medium, click, host, coalesce(reached, 0) as reached, count(*)::int as n from came left join did using (person) group by 1, 2, 3, 4, 5`)
  ).rows;
  // reached[i] is how many got to step i or past it. The first is everyone who came.
  const channels = new Map<string, number[]>();
  for (const r of rows) {
    const c = channelOf(r);
    const x = channels.get(c) ?? channels.set(c, Array(steps.length + 1).fill(0)).get(c)!;
    for (let i = 0; i <= r.reached; i++) x[i]! += r.n;
  }
  const list = [...channels].map(([channel, reached]) => ({ channel, reached })).sort((a, b) => b.reached[0]! - a.reached[0]!);

  // For the people who bought: which visit it was, and how long after the first.
  const last = steps.at(-1)!;
  const took = (
    await tx.execute<{ visit: number; n: number; days: number }>(sql`
      with ${visits(ws, w.from - LOOKBACK, w.to)}, ${sales(ws, last, w.from, w.to)},
      firsts as (select person, min(at) as at from sales where person is not null group by 1),
      counted as (select f.person, count(*)::int as visit, extract(epoch from (max(f.at) - min(v.at))) / 86400 as days from firsts f join visits v on v.person = f.person and v.at <= f.at + interval '1 minute' group by 1)
      select least(visit, 5) as visit, count(*)::int as n, percentile_cont(0.5) within group (order by days)::float8 as days from counted group by 1 order by 1`)
  ).rows;
  const seen = (await tx.execute<{ name: string; n: number }>(sql`select name, count(*)::int as n from events where workspace_id = ${ws} and name is not null and received_at >= ${iso(w.from)} group by 1 order by 2 desc, 1 limit 100`)).rows;
  return {
    days: w.days,
    kind: w.kind,
    model,
    steps,
    reached: Array.from({ length: steps.length + 1 }, (_, i) => list.reduce((n, c) => n + c.reached[i]!, 0)),
    channels: list,
    took: Array.from({ length: 5 }, (_, i) => ({ visit: i + 1, people: took.find((t) => t.visit === i + 1)?.n ?? 0, days: took.find((t) => t.visit === i + 1)?.days ?? null })),
    events: seen,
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
const hostOf = (url: string | undefined) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

// B249: a person's events as visits, newest first. An event from the shop's server joins the
// visit it happened in, or stands alone.
async function story(tx: Tx, ws: string, id: string) {
  const [p] = await tx.select().from(profiles).where(and(eq(profiles.workspaceId, ws), eq(profiles.id, id)));
  if (!p) return null;
  const root = p.mergedInto ?? p.id;
  const all = await tx.select({ id: profiles.id }).from(profiles).where(and(eq(profiles.workspaceId, ws), or(eq(profiles.id, root), eq(profiles.mergedInto, root))));
  const rows = await tx
    .select({ eventId: events.eventId, at: events.receivedAt, type: events.type, name: events.name, body: events.body, source: sources.name, from: sources.type })
    .from(events)
    .innerJoin(sources, eq(sources.id, events.sourceId))
    .where(and(eq(events.workspaceId, ws), inArray(events.profileId, all.map((x) => x.id))))
    .orderBy(desc(events.receivedAt), desc(events.id))
    .limit(KEPT);
  // A product seen once with its name keeps it wherever only its id is given.
  const names = new Map<string, string>();
  for (const r of rows) for (const x of commerce((r.body as Body).properties).products) if (x.name) names.set(x.id, x.name);

  type Did = { eventId: string; at: Date; type: string; name: string | null; products: { id: string; name: string | null }[]; value: number | null; currency: string | null; page: string | null };
  type Visit = { at: Date; until: Date; channel: string | null; campaign: string | null; source: string; did: Did[] };
  const out: Visit[] = [];
  const seen = new Set<string>();
  let visit: Visit | undefined;
  const landed = new Set<Visit>();
  for (const r of rows.reverse()) {
    // The site's copy and the server's are one event.
    if (seen.has(r.eventId)) continue;
    seen.add(r.eventId);
    const body = r.body as Body;
    if (!visit || r.at.getTime() - visit.until.getTime() > QUIET) out.push((visit = { at: r.at, until: r.at, channel: null, campaign: null, source: r.source, did: [] }));
    // How they came is on the first event that says. An identify can arrive before the page.
    const says = !!(body.context?.campaign ?? body.context?.page);
    if (r.from === "browser" && (visit.channel === null || (says && !landed.has(visit)))) {
      if (says) landed.add(visit);
      const page = body.context?.page;
      const host = hostOf(page?.referrer);
      const at = `${page?.url ?? ""}${page?.search ?? ""}`;
      const tags = new URLSearchParams(at.slice(at.indexOf("?") + 1).split("#")[0]);
      const c = body.context?.campaign ?? { source: tags.get("utm_source") ?? "", medium: tags.get("utm_medium") ?? "", name: tags.get("utm_campaign") ?? "" };
      visit.channel = channelOf({ source: c["source"] || null, medium: c["medium"] || null, host: host === hostOf(page?.url) ? null : host, click: /[?&](gclid|gbraid|wbraid|msclkid|fbclid|ttclid|li_fat_id|ScCid|epik)=/.exec(at)?.[1] ?? null });
      visit.campaign = c["name"] || null;
    }
    visit.until = r.at;
    const bought = commerce(body.properties);
    visit.did.push({ eventId: r.eventId, at: r.at, type: r.type, name: r.name, products: bought.products.map((x) => ({ id: x.id, name: names.get(x.id) ?? null })), value: r.type === "track" ? (bought.value ?? null) : null, currency: bought.currency ?? null, page: r.type === "page" ? pageOf(body) : null });
  }
  return { visits: out.reverse(), more: rows.length === KEPT };
}

export function insightRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const model = (q: Record<string, string | undefined>) => (q["model"] === "first" ? "first" : "last");
  w.get("/performance", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    return c.json(await c.get("ws")(async (tx) => performance(tx, await windowOf(tx, ws, q, deps.now().getTime()), model(q))));
  });
  w.get("/journeys", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    const chosen = (c.req.queries("step") ?? []).map((s) => s.trim()).filter(Boolean);
    if (chosen.length > 6 || chosen.some((s) => s.length > 200) || new Set(chosen).size !== chosen.length) throw new ApiError(400, "choose up to 6 different steps");
    const out = await c.get("ws")(async (tx) => {
      const win = await windowOf(tx, ws, q, deps.now().getTime());
      return journeys(tx, win, model(q), chosen.length ? chosen : [...STEPS[win.kind]]);
    });
    return c.json(out);
  });
  w.get("/profiles/:id/story", async (c) => {
    const id = c.req.param("id");
    const found = /^[0-9a-f-]{36}$/.test(id) ? await c.get("ws")((tx) => story(tx, c.get("member").workspaceId, id)) : null;
    if (!found) throw new ApiError(404, "no such profile");
    return c.json(found);
  });
  return w;
}
