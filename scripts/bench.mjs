// Load test: the real collector and worker against a database of their own, and a pretend tool that
// takes what they send. Run it with `pnpm bench`, and see docs/operations.md for the numbers.
//   --rate 1000      events a second to offer, 0 for as fast as it goes
//   --seconds 30     for how long
//   --batch 5        events in a request
//   --clients 1      workspaces the traffic is spread over
//   --workers 1      worker processes
//   --history 0      events already there, to test with full tables
//   --visitors 20000 how many people the traffic comes from
//   --slow 0         milliseconds the tool takes to answer
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import pg from "../packages/db/node_modules/pg/lib/index.js";

const { values: a } = parseArgs({
  options: {
    rate: { type: "string", default: "1000" },
    seconds: { type: "string", default: "30" },
    batch: { type: "string", default: "5" },
    clients: { type: "string", default: "1" },
    workers: { type: "string", default: "1" },
    history: { type: "string", default: "0" },
    visitors: { type: "string", default: "20000" },
    slow: { type: "string", default: "0" },
    keep: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
    profile: { type: "string" },
  },
});
const N = Object.fromEntries(
  Object.entries(a).map(([k, v]) => [k, typeof v === "string" && k !== "profile" ? Number(v) : v]),
);
const say = (...x) => a.json || console.log(...x);

const ADMIN = process.env.BENCH_DATABASE_URL ?? "postgres://olanva:olanva@localhost:5434/olanva";
const name = `bench_${randomBytes(4).toString("hex")}`;
const admin = new pg.Client({ connectionString: ADMIN });
await admin.connect();
await admin.query(`create database ${name}`);
const url = Object.assign(new URL(ADMIN), { pathname: `/${name}` }).toString();
const { migrate } = await import("../packages/db/dist/index.js");
const { encodeOlConsent, encodeOlId } = await import("../packages/cookies/dist/index.js");
await migrate(url);
const db = new pg.Pool({ connectionString: url, max: 4 });

// The pretend tool: when each event reached it.
const arrived = new Map();
let requests = 0;
const tool = createServer((req, res) => {
  const parts = [];
  req.on("data", (d) => parts.push(d));
  req.on("end", () => {
    requests++;
    const at = Date.now();
    const got = JSON.parse(Buffer.concat(parts).toString());
    for (const e of got.batch ?? [got]) if (e.messageId && !arrived.has(e.messageId)) arrived.set(e.messageId, at);
    setTimeout(() => res.end("ok"), N.slow);
  });
});
await new Promise((r) => tool.listen(0, "127.0.0.1", r));

const clients = [];
for (let i = 0; i < N.clients; i++) {
  const ws = randomUUID();
  const key = `wk_${randomBytes(12).toString("hex")}`;
  await db.query("insert into workspaces (id, name) values ($1, $2)", [ws, `Client ${i}`]);
  const src = (
    await db.query(
      "insert into sources (workspace_id, name, type, write_key, origins) values ($1, 'web', 'browser', $2, '{https://shop.example}') returning id",
      [ws, key],
    )
  ).rows[0].id;
  const config = {
    v: 1,
    plan: { "Order Completed": { conversion: true } },
    destinations: {
      hook: {
        module: "webhook",
        settings: { url: `http://127.0.0.1:${tool.address().port}/in` },
        purposes: ["analytics"],
        enabled: true,
      },
    },
    rules: {},
    rollups: {},
    audiences: { buyers: { name: "Buyers", rule: { event: "Order Completed", days: 30 }, destinations: [] } },
    traitQueries: {},
  };
  await db.query(
    "insert into config_versions (workspace_id, version, body, kind, author, published_at, changes) values ($1, 1, $2, 'publish', 'bench', now() - interval '1 day', '[]')",
    [ws, config],
  );
  clients.push({ ws, key, src });
}

const consent = { purposes: ["analytics", "marketing"], signals: { answered: true } };
const person = () => Math.floor(Math.random() ** 2 * N.visitors);
function event(n) {
  const dice = Math.random();
  const base = {
    messageId: randomUUID(),
    anonymousId: `anon-${n}`,
    timestamp: new Date().toISOString(),
    context: {
      consent,
      page: { url: `https://shop.example/p/${n % 300}`, title: "A plant" },
      campaign: { source: "newsletter", medium: "email", name: "spring" },
    },
  };
  if (dice < 0.6) return { ...base, type: "page", properties: { url: base.context.page.url, path: `/p/${n % 300}` } };
  if (dice < 0.65)
    return {
      ...base,
      type: "identify",
      userId: `user-${n}`,
      traits: { email: `p${n}@shop.example`, firstName: "Ana" },
    };
  if (dice < 0.7)
    return {
      ...base,
      type: "track",
      userId: `user-${n}`,
      event: "Order Completed",
      properties: {
        order_id: randomUUID().slice(0, 12),
        value: 64,
        currency: "USD",
        products: [{ id: "monstera", price: 32, quantity: 2 }],
      },
    };
  return {
    ...base,
    type: "track",
    event: dice < 0.85 ? "Product Viewed" : "Product Added",
    properties: { product_id: `sku-${n % 300}`, price: 32, currency: "USD" },
  };
}

if (N.history) {
  say(`filling ${N.history.toLocaleString()} past events…`);
  for (const c of clients) {
    const each = Math.floor(N.history / clients.length);
    for (let at = 0; at < each; at += 100_000)
      await db.query(
        `insert into events (workspace_id, source_id, event_id, received_at, type, name, anonymous_id, body, config_version)
         select $1, $2, gen_random_uuid()::text, now() - random() * interval '89 days', 'track', case when g % 14 = 0 then 'Order Completed' else 'Product Viewed' end, 'anon-' || (g % $3::int),
           jsonb_build_object('type','track','event','Product Viewed','anonymousId','anon-' || (g % $3::int),'properties',jsonb_build_object('product_id','sku-' || (g % 300),'value',64,'currency','USD'),'context',jsonb_build_object('consent',jsonb_build_object('purposes',array['analytics','marketing']),'page',jsonb_build_object('url','https://shop.example/p/' || (g % 300)))), 1
         from generate_series(1, $4::int) g`,
        [c.ws, c.src, N.visitors, Math.min(100_000, each - at)],
      );
  }
  await db.query("vacuum analyze events");
}

const env = {
  ...process.env,
  DATABASE_URL: url,
  S3_ENDPOINT: process.env.BENCH_S3 ?? "http://localhost:9010",
  S3_BUCKET: name.replace("_", "-"),
  AWS_ACCESS_KEY_ID: "olanva",
  AWS_SECRET_ACCESS_KEY: "olanva-secret",
  OLANVA_SECRET_KEY: Buffer.alloc(32, 7).toString("base64"),
  OLANVA_AUTH_SECRET: "bench-bench-bench-bench-bench-bench",
  OLANVA_PUBLIC_URL: "http://localhost:1",
  OLANVA_PLUGIN_DIR: "/tmp/olanva-bench-plugins",
  OLANVA_PRIVATE_HOSTS: "all",
  OLANVA_RATES_URL: "http://127.0.0.1:1/",
};
const run = (file, more = {}, args = []) => {
  const p = spawn(process.execPath, [...args, new URL(`../apps/${file}`, import.meta.url).pathname], {
    env: { ...env, ...more },
    stdio: ["ignore", "pipe", "pipe"],
  });
  p.stderr.on(
    "data",
    (d) =>
      /rates|Deprecation|trace-dep/.test(d) ||
      process.stderr.write(`[${file.split("/")[0]}] ${String(d).slice(0, 600)}`),
  );
  return p;
};
await new Promise((ok, no) =>
  run("worker/dist/setup.js").on("exit", (c) => (c ? no(new Error("setup failed")) : ok())),
);
const port = 18000 + Math.floor(Math.random() * 1000);
const prof = (what) => (a.profile === what ? ["--cpu-prof", "--cpu-prof-dir=/tmp/olanva-bench"] : []);
const ingest = run("ingest/dist/main.js", { PORT: String(port) }, prof("ingest"));
await new Promise((r) => ingest.stdout.on("data", (d) => /listening/.test(d) && r()));
const workers = Array.from({ length: N.workers }, () => run("worker/dist/main.js", {}, prof("worker")));
await Promise.all(workers.map((w) => new Promise((r) => w.stdout.on("data", (d) => /started/.test(d) && r()))));

const cpu = async (p) => {
  const { execFileSync } = await import("node:child_process");
  const [m, s] = execFileSync("ps", ["-o", "cputime=", "-p", String(p.pid)])
    .toString()
    .trim()
    .split(":");
  return Number(m) * 60 + Number(s);
};

// Offered at a steady rate whatever the answers do, as visitors don't wait for each other.
say(
  `offering ${N.rate || "as many as it takes"} events a second for ${N.seconds}s, ${N.clients} client(s), ${N.workers} worker(s), ${N.history.toLocaleString()} past events`,
);
const sent = new Map();
const took = [];
const trace = [];
let refused = 0;
let open = 0;
const from = performance.now();
const cpu0 = [await cpu(ingest), (await Promise.all(workers.map(cpu))).reduce((x, y) => x + y, 0)];
const send = async () => {
  const c = clients[Math.floor(Math.random() * clients.length)];
  // One visitor a request, with the cookie the collector keeps them by.
  const n = person();
  const batch = Array.from({ length: N.batch }, () => event(n));
  const body = JSON.stringify({ writeKey: c.key, batch });
  const at = performance.now();
  const wall = Date.now();
  open++;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/batch`, {
      method: "POST",
      headers: {
        origin: "https://shop.example",
        "content-type": "application/json",
        // A browser's name, as one that calls itself a script is a bot and counts for nothing (B315).
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15",
        cookie: `ol_id=${encodeOlId({ a: `anon-${n}` })}; ol_consent=${encodeOlConsent({ p: consent.purposes, t: Date.now(), cv: "1" })}`,
      },
      body,
    });
    await res.arrayBuffer();
    if (res.ok) for (const e of batch) sent.set(e.messageId, wall);
    else refused++;
  } catch {
    refused++;
  }
  open--;
  took.push(performance.now() - at);
  if (process.env.BENCH_TRACE) trace.push([Math.round(at - from), Math.round(performance.now() - at)]);
};
const backlog = [];
const watch = setInterval(
  async () => backlog.push(Number((await db.query("select count(*) n from ingest_queue")).rows[0].n)),
  2000,
);
if (N.rate) {
  const gap = (N.batch / N.rate) * 1000;
  for (let i = 0; performance.now() - from < N.seconds * 1000; i++) {
    const due = from + i * gap;
    const wait = due - performance.now();
    if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    else if (i % 50 === 0) await new Promise((r) => setImmediate(r));
    void send();
  }
} else
  await Promise.all(
    Array.from({ length: 32 }, async () => {
      while (performance.now() - from < N.seconds * 1000) await send();
    }),
  );
while (open) await new Promise((r) => setTimeout(r, 10));
const offered = (performance.now() - from) / 1000;
const cpu1 = [await cpu(ingest), (await Promise.all(workers.map(cpu))).reduce((x, y) => x + y, 0)];
const atEnd = arrived.size;

// Then how long the rest takes, up to two minutes.
const drainFrom = performance.now();
while (arrived.size < sent.size && performance.now() - drainFrom < 120_000)
  await new Promise((r) => setTimeout(r, 100));
const drained = (performance.now() - drainFrom) / 1000;
clearInterval(watch);

if (process.env.BENCH_TRACE) (await import("node:fs")).writeFileSync(process.env.BENCH_TRACE, JSON.stringify(trace));
const pct = (list, p) =>
  list.length ? list.sort((x, y) => x - y)[Math.min(list.length - 1, Math.floor(list.length * p))] : NaN;
const late = [...arrived].filter(([id]) => sent.has(id)).map(([id, at]) => at - sent.get(id));
const size = (await db.query("select pg_size_pretty(pg_database_size(current_database())) s")).rows[0].s;
const out = {
  accepted: Math.round(sent.size / offered),
  refused,
  acceptMs: { p50: +pct(took, 0.5).toFixed(1), p95: +pct(took, 0.95).toFixed(1), p99: +pct(took, 0.99).toFixed(1) },
  delivered: Math.round(atEnd / offered),
  arrived: arrived.size,
  sent: sent.size,
  requests,
  deliverSeconds: { p50: +(pct(late, 0.5) / 1000).toFixed(1), p95: +(pct(late, 0.95) / 1000).toFixed(1) },
  drainSeconds: +drained.toFixed(1),
  worstQueue: Math.max(0, ...backlog),
  cpu: { collector: +((cpu1[0] - cpu0[0]) / offered).toFixed(2), workers: +((cpu1[1] - cpu0[1]) / offered).toFixed(2) },
  size,
};
if (a.json) console.log(JSON.stringify(out));
else
  console.log(`accepted ${out.accepted}/s (${refused} refused), answered in p50 ${out.acceptMs.p50} ms, p95 ${out.acceptMs.p95} ms, p99 ${out.acceptMs.p99} ms
delivered ${out.delivered}/s while it ran, p50 ${out.deliverSeconds.p50}s, p95 ${out.deliverSeconds.p95}s, ${out.arrived} of ${out.sent} arrived, the last ${out.drainSeconds}s after the end
longest queue ${out.worstQueue}, processors used: collector ${out.cpu.collector}, workers ${out.cpu.workers}. Database ${size}`);

const top = await db
  .query(
    "select calls, round(total_exec_time)::int ms, round(mean_exec_time::numeric, 2) mean, left(regexp_replace(query, '\\s+', ' ', 'g'), 150) q from pg_stat_statements where dbid = (select oid from pg_database where datname = current_database()) order by total_exec_time desc limit 14",
  )
  .catch(() => undefined);
if (top && !a.json)
  for (const r of top.rows)
    console.log(
      `${String(r.ms).padStart(7)} ms ${String(r.calls).padStart(7)} calls ${String(r.mean).padStart(7)} each  ${r.q}`,
    );

for (const p of [ingest, ...workers]) p.kill("SIGTERM");
await Promise.race([
  Promise.all([ingest, ...workers].map((p) => new Promise((r) => p.on("exit", r)))),
  new Promise((r) => setTimeout(r, 15_000)),
]);
for (const p of [ingest, ...workers]) p.kill("SIGKILL");
await db.end();
if (a.keep) say(`kept ${url}`);
else await admin.query(`drop database ${name} with (force)`);
await admin.end();
process.exit(0);
