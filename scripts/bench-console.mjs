// How long each page of the console takes for a client with a lot behind them. Fills a database of
// its own once, and keeps it for the next run. `node scripts/bench-console.mjs --events 5000000`
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import pg from "../packages/db/node_modules/pg/lib/index.js";

const { values: a } = parseArgs({
  options: {
    events: { type: "string", default: "5000000" },
    people: { type: "string", default: "500000" },
    only: { type: "string" },
    explain: { type: "string" },
  },
});
const ADMIN = process.env.BENCH_DATABASE_URL ?? "postgres://olanva:olanva@localhost:5434/olanva";
const E = Number(a.events);
const P = Number(a.people);
const name = `console_${E}_${P}`;
const admin = new pg.Client({ connectionString: ADMIN });
await admin.connect();
const url = Object.assign(new URL(ADMIN), { pathname: `/${name}` }).toString();
const { connect } = await import("../packages/db/dist/index.js");
const { createApi, Tail } = await import("../apps/api/dist/index.js");
const { catalogue } = await import("../packages/catalogue/dist/index.js");
const { fillVisits } = await import("../packages/insights/dist/index.js");
const ws = "00000000-0000-4000-8000-000000000001";
const src = "00000000-0000-4000-8000-000000000002";
const user = "bench-user";
const fresh = !(await admin.query("select 1 from pg_database where datname = $1", [name])).rowCount;
// One left half filled starts again.
const full = fresh
  ? false
  : (
      await admin.query(
        "select 1 from pg_shdescription d join pg_database b on b.oid = d.objoid where b.datname = $1",
        [name],
      )
    ).rowCount > 0;
if (!fresh && !full) await admin.query(`drop database ${name} with (force)`);
if (!full) await admin.query(`create database ${name}`);
await admin.end();
// The accounts' tables too, as the setup step makes them.
await new Promise((ok, no) =>
  spawn(process.execPath, [new URL("../apps/worker/dist/setup.js", import.meta.url).pathname], {
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL: url,
      S3_ENDPOINT: "http://localhost:9010",
      S3_BUCKET: "bench-console",
      AWS_ACCESS_KEY_ID: "olanva",
      AWS_SECRET_ACCESS_KEY: "olanva-secret",
      OLANVA_SECRET_KEY: Buffer.alloc(32, 7).toString("base64"),
      OLANVA_AUTH_SECRET: "bench-bench-bench-bench-bench-bench",
      OLANVA_PUBLIC_URL: "http://localhost:1",
    },
  }).on("exit", (c) => (c ? no(new Error("setup failed")) : ok())),
);
const db = new pg.Pool({ connectionString: url, max: 4 });
if (!full) {
  const t = performance.now();
  const step = async (what, sql, p = []) => (
    await db.query(sql, p),
    console.log(`  ${what}, ${((performance.now() - t) / 1000).toFixed(0)}s`)
  );
  console.log(`filling ${E.toLocaleString()} events of ${P.toLocaleString()} people…`);
  await db.query(
    "insert into workspaces (id, name, kind, buyers, currency) values ($1, 'Big client', 'both', 'both', 'USD')",
    [ws],
  );
  await db.query(
    "insert into sources (id, workspace_id, name, type, write_key, origins) values ($1, $2, 'web', 'browser', 'wk_console', '{https://shop.example}')",
    [src, ws],
  );
  const config = {
    v: 1,
    plan: { "Order Completed": { conversion: true }, "Lead Created": { conversion: true } },
    destinations: {
      hook: { module: "webhook", settings: { url: "https://hook.example" }, purposes: ["analytics"], enabled: true },
      meta: { module: "meta", settings: { pixelId: "1234567890" }, purposes: ["marketing"], enabled: true },
    },
    audiences: {
      buyers: { name: "Buyers", rule: { event: "Order Completed", days: 30 }, destinations: [] },
      lapsed: {
        name: "Lapsed",
        rule: { all: [{ event: "Order Completed", days: 90 }, { not: { event: "Order Completed", days: 30 } }] },
        destinations: [],
      },
    },
  };
  await db.query(
    "insert into config_versions (workspace_id, version, body, kind, author, published_at, changes) values ($1, 1, $2, 'publish', 'bench', now() - interval '91 days', '[]')",
    [ws, config],
  );
  // Person n is md5-made, so every table can name them without looking anyone up.
  const pid = (n) => `md5('p' || ${n})::uuid`;
  await step(
    "people",
    `insert into profiles (id, workspace_id, created_at) select ${pid("n")}, $1::uuid, now() - random() * interval '90 days' from generate_series(1, $2::int) n`,
    [ws, P],
  );
  await step(
    "identifiers",
    `insert into identifiers (workspace_id, type, value, profile_id, first_seen, last_seen) select $1::uuid, 'anonymous_id', 'a' || n, ${pid("n")}, now() - interval '60 days', now() - random() * interval '30 days' from generate_series(1, $2::int) n
    union all select $1::uuid, 'email', 'p' || n || '@' || case when n % 5 = 0 then 'company' || n % 4000 || '.example' else 'mail.example' end, ${pid("n")}, now() - interval '60 days', now() from generate_series(1, $2::int, 4) n`,
    [ws, P],
  );
  await step(
    "details",
    `insert into traits (workspace_id, profile_id, name, value, source, at) select $1::uuid, ${pid("n")}, t, to_jsonb(case t when 'first_utm_source' then (array['google','facebook','newsletter','bing'])[1 + n % 4] when 'firstName' then 'Ana' || n else 'v' || n % 50 end), 'web', now() - random() * interval '80 days' from generate_series(1, $2::int, 2) n, unnest(array['first_utm_source','first_utm_medium','firstName']) t`,
    [ws, P],
  );
  await step(
    "choices",
    `insert into profile_consent (workspace_id, profile_id, purpose, granted, source, at) select $1::uuid, ${pid("n")}, p, n % 7 <> 0, 'browser', now() from generate_series(1, $2::int) n, unnest(array['analytics','marketing']) p`,
    [ws, P],
  );
  for (let at = 0; at < E; at += 500_000)
    await step(
      `events ${Math.min(E, at + 500_000).toLocaleString()}`,
      `
      insert into events (workspace_id, source_id, event_id, received_at, type, name, anonymous_id, order_id, config_version, profile_id, counted, body)
      select $1::uuid, $2::uuid, 'e' || g, at, case when k < 60 then 'page' else 'track' end, nm, 'a' || n, case when nm = 'Order Completed' then 'o' || g end, 1, ${pid("n")}, k >= 60,
        jsonb_strip_nulls(jsonb_build_object('type', case when k < 60 then 'page' else 'track' end, 'event', nm, 'messageId', 'e' || g, 'anonymousId', 'a' || n, 'timestamp', at,
          'properties', case when nm = 'Order Completed' then jsonb_build_object('order_id', 'o' || g, 'value', 20 + g % 180, 'currency', case when g % 9 = 0 then 'MYR' else 'USD' end, 'products', jsonb_build_array(jsonb_build_object('id', 'sku' || g % 300, 'price', 20, 'quantity', 1))) else jsonb_build_object('path', '/p/' || g % 300) end,
          'context', jsonb_build_object('consent', jsonb_build_object('purposes', array['analytics','marketing']), 'session', jsonb_build_object('id', 's' || n || '-' || g % 3, 'startedAt', at - interval '5 minutes'), 'page', jsonb_build_object('url', 'https://shop.example/p/' || g % 300, 'referrer', case when v % 4 = 0 then 'https://www.google.com/' end),
            'campaign', case when v % 5 < 2 then jsonb_build_object('source', (array['google','facebook','newsletter'])[1 + v % 3], 'medium', (array['cpc','paid','email'])[1 + v % 3], 'name', 'c' || v % 40) end)))
      from (
        -- Six events a visit, a visit after the other, more of them by a few who come often.
        select g, v, n, base + ((g - 1) % 6) * interval '40 seconds' as at, g % 100 as k, case when g % 100 >= 98 then 'Order Completed' when g % 100 >= 96 then 'Lead Created' when g % 100 >= 80 then 'Product Added' when g % 100 >= 60 then 'Product Viewed' end as nm
        from (select v, 1 + floor(power(random(), 2) * $3::int)::int as n, now() - interval '89 days' + (v * 6.0 / ${E}) * interval '89 days' as base from generate_series(($4::int) / 6, $5::int / 6) v) visit, lateral generate_series(greatest(v * 6 + 1, $4::int + 1), least(v * 6 + 6, $5::int)) g order by g) x`,
      [ws, src, P, at, Math.min(E, at + 500_000)],
    );
  await step(
    "deliveries",
    `insert into deliveries (workspace_id, event_row, event_id, destination, path, status, skip_reason, attempts, config_version, created_at, updated_at)
    select $1::uuid, id, event_id, d, 'server', case when d = 'meta' and id % 7 = 0 then 'skipped' when id % 500 = 0 then 'dead' else 'sent' end, case when d = 'meta' and id % 7 = 0 then 'consent not granted for marketing' end, 1, 1, received_at, received_at from events, unnest(array['hook','meta']) d where received_at > now() - interval '30 days'`,
    [ws],
  );
  const filler = connect(url);
  await fillVisits(filler, (l) => console.log(`  ${l}, ${((performance.now() - t) / 1000).toFixed(0)}s`));
  await filler.$client.end();
  await step(
    "daily counts",
    `insert into rollups (workspace_id, profile_id, event, day, dims, currency, count, value_sum) select $1::uuid, profile_id, name, received_at::date, '', coalesce(body->'properties'->>'currency', ''), count(*), sum(coalesce((body->'properties'->>'value')::float8, 0)) from events where type = 'track' group by 2, 3, 4, 6`,
    [ws],
  );
  await step(
    "sales in a shop",
    `update events set body = jsonb_set(body, '{context,offline}', '"store"') where id in (select id from events where name = 'Order Completed' order by id desc limit 5000)`,
  );
  await step("tidying", "vacuum analyze");
  await db.query(`comment on database ${name} is 'filled'`);
}

const app_db = connect(url);
// Signed in as the owner without a password, as only reading is timed.
const auth = {
  handler: () => new Response("no", { status: 404 }),
  api: {
    getSession: async () => ({
      user: { id: user, email: "bench@example.com", name: "Bench", role: "admin" },
      session: { id: "s" },
    }),
  },
};
await db.query(
  `insert into auth."user" (id, name, email, "emailVerified", role) values ($1, 'Bench', 'bench@example.com', true, 'admin') on conflict do nothing`,
  [user],
);
await db.query("insert into members (workspace_id, user_id, role) values ($1, $2, 'owner') on conflict do nothing", [
  ws,
  user,
]);
const app = createApi({
  db: app_db,
  auth,
  catalogue,
  secretKey: randomBytes(32),
  publicUrl: "http://localhost",
  now: () => new Date(),
  ...(Tail && { tail: new Tail(app_db) }),
});
const get = async (path) => {
  const t = performance.now();
  const res = await app.request(path, { headers: { origin: "http://localhost" } });
  const text = await res.text();
  return { ms: performance.now() - t, status: res.status, size: text.length, text };
};
const w = `/api/v1/w/${ws}`;
const PAGES = {
  Workspaces: ["/api/v1/overview"],
  Home: [`${w}/checklist`, `${w}/attention`, `${w}/draft`, `${w}/alerts`],
  Performance: [`${w}/performance?days=30`, `${w}/performance?days=90`],
  "Look closer": [
    `${w}/breakdown?by=page&days=30`,
    `${w}/breakdown?by=page&days=90`,
    `${w}/breakdown?by=site&days=30`,
    `${w}/times?days=30`,
    `${w}/returning?days=30`,
  ],
  "Behind the sales": [`${w}/helped?days=30`, `${w}/helped?days=90`, `${w}/worth?days=30`, `${w}/heard?days=30`],
  "Landing pages": [`${w}/landing-pages?days=30`, `${w}/landing-pages?days=90`, `${w}/page-tests`],
  Goals: [`${w}/goals`],
  Journeys: [`${w}/journeys?days=30`],
  People: [`${w}/profiles/recent`, `${w}/profiles/recent?show=spent`, `${w}/profiles/recent?q=p77`],
  "A person": [`${w}/profiles/PERSON`, `${w}/profiles/PERSON/activity`, `${w}/profiles/PERSON/story`],
  Companies: [
    `${w}/companies?days=30`,
    `${w}/companies?days=30&q=ana77`,
    `${w}/companies/people?days=30&key=company5.example`,
  ],
  Matching: [`${w}/matching`],
  Tracking: [`${w}/event-names`, `${w}/trait-names`, `${w}/violations`],
  "What goes where": [`${w}/reach?days=7`, `${w}/reach?days=30`],
  Health: [`${w}/health?tz=UTC`],
  "Live events": [`${w}/events`, `${w}/events?q=o4999998`],
  "An event": [`${w}/events/e4999998`],
  "Offline sales": [`${w}/offline`],
  Audiences: [`${w}/audiences`],
  Money: [`${w}/money`],
  Preview: [`${w}/preview`],
  Leads: [`${w}/leads?days=30`, `${w}/leads?days=90`],
  "Ad costs": [`${w}/spend`],
  "A campaign": [`${w}/campaign?platform=meta&of=c1&days=30`],
  Sources: [`${w}/sources`, `${w}/sources/${src}/health`, `${w}/setup`],
  "Campaign links": [`${w}/short-links`, `${w}/filters`],
  History: [`${w}/versions`, `${w}/audit`, `${w}/replays`],
  Privacy: [`${w}/privacy/requests`],
};
await db.query("update sources set origins = '{https://shop.example,https://lp.example}' where id = $1", [src]);
await db.query(
  "insert into landing_pages (workspace_id, name, url, site, path, created_by, created_at) select $1, 'Page ' || i, 'https://shop.example/p/' || i, 'shop.example', '/p/' || i, 'bench', now() from generate_series(0, 9) i on conflict do nothing",
  [ws],
);
await db.query(
  "insert into goals (workspace_id, measure, amount, currency, tz, set_by, set_at) values ($1, 'sales', 1e6, 'USD', 'UTC', 'bench', now()), ($1, 'orders', 1e5, null, 'UTC', 'bench', now()), ($1, 'leads', 1e5, null, 'UTC', 'bench', now()) on conflict do nothing",
  [ws],
);
const ads = "00000000-0000-4000-8000-000000000003";
await db.query(
  "insert into sources (id, workspace_id, name, type, module, write_key, origins) values ($1, $2, 'meta-ads', 'connector', 'meta-ads-spend', 'wk_ads', '{}') on conflict do nothing",
  [ads, ws],
);
await db.query(
  "insert into ad_costs (workspace_id, source_id, platform, channel, day, campaign_id, campaign, spend, currency, clicks, impressions) select $1, $2, 'meta', 'Paid social', current_date - d, 'c' || c, 'c' || c, 10 + c, 'USD', 5, 100 from generate_series(0, 89) d, generate_series(0, 39) c on conflict do nothing",
  [ws, ads],
);
const person = (await db.query("select md5('p5')::uuid id")).rows[0].id;
for (const [page, paths] of Object.entries(PAGES)) {
  if (a.only && !page.toLowerCase().includes(a.only.toLowerCase())) continue;
  for (const raw of paths) {
    const path = raw.replace("PERSON", person);
    const [first, again] = [await get(path), await get(path)];
    console.log(
      `${String(Math.round(first.ms)).padStart(7)} ms ${String(Math.round(again.ms)).padStart(7)} again  ${first.status}  ${page}: ${path.replace(w, "")} ${first.status === 200 ? `${Math.round(first.size / 1024)} KB` : first.text.slice(0, 120)}`,
    );
  }
}
process.exit(0);
