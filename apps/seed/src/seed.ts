// Fills a workspace with weeks of a small shop's traffic, so every console screen has something
// to show. It runs the real collector, API and worker in this process on a clock it moves day
// by day, so history lands where it would have. For development only. Stop pnpm dev first, or
// its worker takes the events and stamps them today.
//
//   node apps/seed/src/seed.ts --workspace <id> [--days 60] [--add leads|spend|offline|refunds]
//
// --add leads gives a workspace that already has its traffic a leads side: visitors from companies,
// and a CRM that closes deals. Its config and draft stay as they are.
// --add refunds gives money back on some of its orders.
// --add offline gives it store and phone sales, most by people who came to the site first.
// --add spend gives it what its Google and Meta ads would have cost, and nothing else.
//
// Reads dev.env's settings from the environment. Sends nothing to a real vendor: the webhook
// goes to OLANVA_SEED_WEBHOOK (the demo shop's /hook by default, shop/server.ts) and the warehouse is a
// local database.
import { addFacts } from "./facts.ts";
import { createHash, randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { S3Client } from "@aws-sdk/client-s3";
import { createApi, Tail } from "@olanva/api";
import { createAuth } from "@olanva/auth";
import { secretKey as readKey, type Config } from "@olanva/config";
import {
  access,
  adCosts,
  apiKeys,
  asSystem,
  configVersions,
  connect,
  hashSecret,
  newApiKey,
  sources,
  workspaces,
} from "@olanva/db";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import {
  deliverDue,
  evaluateAudiences,
  flushRawLog,
  routeBatch,
  runTraitQueries,
  runWarehouses,
  VersionCache,
} from "@olanva/worker";
import { and, eq, sql } from "drizzle-orm";
import pg from "pg";

const { values: args } = parseArgs({
  options: { workspace: { type: "string" }, days: { type: "string", default: "60" }, add: { type: "string" } },
});
const ws = args.workspace;
const days = Number(args.days);
if (!ws || !Number.isInteger(days) || days < 1 || days > 85)
  fail("usage: seed --workspace <id> [--days 1-85] [--add leads|spend|offline|refunds]");
if (args.add !== undefined && !["leads", "spend", "offline", "refunds"].includes(args.add))
  fail("--add takes leads, spend, offline or refunds");
const adding = args.add !== undefined;

function env(name: string): string {
  const v = process.env[name];
  if (!v) fail(`${name} is not set. Run with dev.env's settings, as pnpm seed does`);
  return v;
}
function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const DAY = 86_400_000;
const realNow = Date.now();
const start = Math.floor(realNow / DAY) * DAY - days * DAY;
let at = start;
const now = () => new Date(at);

// The same shop every run.
let seed = 20261221;
function rand(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const chance = (p: number) => rand() < p;

const databaseUrl = env("DATABASE_URL");
const db = connect(databaseUrl);
const secretKey = readKey(env("OLANVA_SECRET_KEY"));
const publicUrl = env("OLANVA_PUBLIC_URL");
const webhookUrl = process.env["OLANVA_SEED_WEBHOOK"] ?? "http://localhost:8070/hook";
const warehouseUrl = Object.assign(new URL(databaseUrl), { pathname: "/olanva_wh" }).toString();
const s3 = new S3Client({
  endpoint: env("S3_ENDPOINT"),
  forcePathStyle: true,
  region: process.env["S3_REGION"] ?? "us-east-1",
});
const bucket = env("S3_BUCKET");

const published = await asSystem(db, (tx) =>
  tx.select({ v: configVersions.version }).from(configVersions).where(eq(configVersions.workspaceId, ws)).limit(1),
);
if (published.length && !adding)
  fail(
    `workspace ${ws} already has a published config. Seed a new workspace, or give it a leads side with --add leads`,
  );
const [owner] = await asSystem(db, (tx) =>
  tx
    .select({ userId: access.userId })
    .from(access)
    .where(and(eq(access.workspaceId, ws), eq(access.role, "owner")))
    .limit(1),
);
if (!owner) fail(`workspace ${ws} has no owner to act as`);

// A shop, a company that sells through leads, or both (B251). Each has its own visitors.
const [space] = await asSystem(db, (tx) =>
  tx.select({ kind: workspaces.kind }).from(workspaces).where(eq(workspaces.id, ws)),
);
const [online, b2b] = [space!.kind !== "leads" && !adding, space!.kind !== "shop" || args.add === "leads"];
if (args.add === "leads" && space!.kind === "shop")
  await asSystem(db, (tx) => tx.update(workspaces).set({ kind: "both", buyers: "both" }).where(eq(workspaces.id, ws)));

const admin = new pg.Client({ connectionString: databaseUrl });
await admin.connect();
if (!(await admin.query("select 1 from pg_database where datname = 'olanva_wh'")).rowCount)
  await admin.query("create database olanva_wh");
await admin.end();

// The webhook's stand-in while seeding. On two days, one of them this week, it is down (503, retried
// the next day) and refuses orders outright for their products field (400, dead), so Health has failures to show.
const badDays = new Set([Math.floor(days * 0.4), days - 2].map((d) => start + d * DAY));
const vendor: typeof fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith(webhookUrl)) throw new Error(`the seed sends nothing to ${url}`);
  if (!badDays.has(Math.floor(at / DAY) * DAY)) return new Response(null, { status: 200 });
  if (String(init?.body ?? "").includes('"products"'))
    return Response.json({ error: "unknown field: products" }, { status: 400 });
  return new Response(null, { status: 503 });
};

const auth = createAuth({ pool: db.$client, secret: env("OLANVA_AUTH_SECRET"), baseURL: publicUrl });
const api = createApi({
  db,
  auth,
  catalogue,
  secretKey,
  publicUrl,
  now,
  tail: new Tail(db),
  rollupDays: 90,
  fetch: vendor,
});
const ingest = createIngest(db, { secretKey, now });
const versions = new VersionCache(db);

// The owner's key for the seed's own API calls, removed when it is done.
const key = newApiKey();
const [k] = await asSystem(db, (tx) =>
  tx
    .insert(apiKeys)
    .values({
      workspaceId: ws,
      userId: owner.userId,
      name: "seed",
      hash: hashSecret(key),
      last4: key.slice(-4),
      createdAt: now(),
    })
    .returning({ id: apiKeys.id }),
);

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await api.request(`/api/v1/w/${ws}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

async function publish(change: (c: Config) => void, note: string) {
  const d = await call<{ revision: number; config: Config }>("GET", "/draft");
  change(d.config);
  await call("PUT", "/draft", { config: d.config, revision: d.revision });
  await call("POST", "/publish", { note });
  await versions.refresh();
}

// What the worker does between days: route the queue, deliver what is due, and load the warehouse.
async function work() {
  await versions.refresh();
  while ((await routeBatch({ db, versions, catalogue, now })) > 0);
  while ((await deliverDue({ db, versions, catalogue, now, secretKey, fetch: vendor })) > 0);
  while ((await flushRawLog({ db, s3, bucket, instance: "seed" })) > 0);
  await runWarehouses({ db, versions, catalogue, now, secretKey, s3, bucket });
}

type Ctx = { site: Record<string, string>; web: string; backend: { writeKey: string; secret: string } };
type Action = { at: number; run: (c: Ctx) => Promise<void> };

const FIRST = [
  "Ava",
  "Ben",
  "Chloe",
  "Dev",
  "Ema",
  "Finn",
  "Grace",
  "Hugo",
  "Iris",
  "Jon",
  "Kim",
  "Leo",
  "Maya",
  "Noah",
  "Olive",
  "Priya",
  "Quinn",
  "Rosa",
  "Sam",
  "Tara",
  "Uma",
  "Vik",
  "Wen",
  "Yara",
  "Zoe",
];
const LAST = [
  "Park",
  "Okafor",
  "Nguyen",
  "Silva",
  "Kowalski",
  "Haddad",
  "Tanaka",
  "Moreau",
  "Brennan",
  "Lindqvist",
  "Ortiz",
  "Rao",
  "Fischer",
  "Abara",
  "Costa",
];
const PRODUCTS = [
  { id: "monstera", name: "Monstera", category: "plants", price: 42 },
  { id: "snake-plant", name: "Snake plant", category: "plants", price: 28 },
  { id: "fiddle-fig", name: "Fiddle leaf fig", category: "plants", price: 65 },
  { id: "pothos", name: "Golden pothos", category: "plants", price: 18 },
  { id: "ceramic-pot", name: "Ceramic pot", category: "pots", price: 24 },
  { id: "terracotta-set", name: "Terracotta set", category: "pots", price: 36 },
  { id: "watering-can", name: "Brass watering can", category: "tools", price: 31 },
  { id: "shears", name: "Pruning shears", category: "tools", price: 22 },
  { id: "potting-mix", name: "Potting mix", category: "care", price: 12 },
] as const;
const CAMPAIGNS = [
  { source: "instagram", medium: "social", name: "spring-repot" },
  { source: "google", medium: "cpc", name: "houseplants" },
  { source: "newsletter", medium: "email", name: "weekly-greens" },
] as const;

// Shoppers arrive more each week. Each picks a consent answer once, then visits a few times.
function makeShoppers(days: number) {
  const out: { actions: Action[] }[] = [];
  for (let i = 0; i < days * 6; i++) {
    const first = Math.floor(Math.sqrt(rand()) * days);
    const name = { first: pick(FIRST), last: pick(LAST) };
    const email = `${name.first}.${name.last}${i}@example.com`.toLowerCase();
    const userId = `cus_${createHash("sha256").update(email).digest("hex").slice(0, 10)}`;
    const purposes = chance(0.7) ? ["analytics", "marketing", "personalization"] : chance(0.65) ? ["analytics"] : [];
    const campaign = chance(0.4) ? pick(CAMPAIGNS) : undefined;
    const keen = rand();
    let browser: { cookie: string; anonymousId: string | null; consent: unknown } | undefined;
    let known = false;
    const actions: Action[] = [];
    let d = first;
    for (let v = 0; d < days; v++) {
      const t0 = start + d * DAY + (8 + Math.floor(rand() * 15)) * 3_600_000 + Math.floor(rand() * 3_600_000);
      const steps: ((c: Ctx) => Promise<void>)[] = [];
      // Some come back by another campaign, so several channels have a part in a sale (B350).
      const from = v === 0 ? campaign : (i + v) % 3 === 0 ? CAMPAIGNS[(i + v) % CAMPAIGNS.length] : undefined;
      // With no analytics consent the SDK has no visitor id, only one for the page (D5).
      const pageId = randomUUID();
      const send = (event: Record<string, unknown>) => async (c: Ctx) => {
        const body = {
          ...event,
          anonymousId: browser!.anonymousId ?? pageId,
          messageId: randomUUID(),
          timestamp: now().toISOString(),
          context: {
            consent: browser!.consent,
            ...(browser!.anonymousId ? {} : { ephemeral: true }),
            ...(from ? { campaign: from } : {}),
            page: { url: "http://localhost:8070/" },
          },
        };
        await expectOk(
          ingest.request("/v1/batch", {
            method: "POST",
            headers: { ...c.site, cookie: browser!.cookie },
            body: JSON.stringify({ writeKey: c.web, batch: [body] }),
          }),
        );
      };
      if (v === 0) {
        steps.push(async (c) => {
          // As the SDK's olanva.consent() sends it.
          const r = await ingest.request("/v1/consent", {
            method: "POST",
            headers: c.site,
            body: JSON.stringify({ writeKey: c.web, purposes, signals: { cmp: "api", answered: true } }),
          });
          await expectOk(r.clone());
          const cookie = r.headers
            .getSetCookie()
            .map((x) => x.split(";")[0])
            .join("; ");
          browser = {
            cookie,
            anonymousId: ((await r.json()) as { anonymousId: string | null }).anonymousId,
            consent: { purposes: ["necessary", ...purposes], signals: { cmp: "api", answered: true } },
          };
        });
      }
      steps.push(send({ type: "page", name: "Home", properties: { path: "/", title: "Fernhollow" } }));
      const seen = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => pick(PRODUCTS));
      for (const p of seen) {
        // A few pages still send the price as text, which the plan flags.
        steps.push(
          send({
            type: "track",
            event: "Product Viewed",
            properties: { product_id: p.id, category: p.category, price: chance(0.04) ? `$${p.price}` : p.price },
          }),
        );
      }
      if (chance(0.05))
        steps.push(send({ type: "track", event: "Wishlist Added", properties: { product_id: seen[0]!.id } }));
      const cart = seen.filter(() => chance(0.25 + keen * 0.4));
      for (const p of cart)
        steps.push(
          send({
            type: "track",
            event: "Product Added",
            properties: { product_id: p.id, price: p.price, quantity: 1 },
          }),
        );
      const total = cart.reduce((s, p) => s + p.price, 0);
      if (cart.length && chance(0.45 + keen * 0.3)) {
        if (!known) {
          known = true;
          steps.push(async (c) => {
            await send({
              type: "identify",
              userId,
              traits: { email, first_name: name.first, last_name: name.last, newsletter: chance(0.5) },
            })(c);
            await send({ type: "track", event: "Signed Up", userId, properties: { method: "checkout" } })(c);
          });
        }
        steps.push(send({ type: "track", event: "Checkout Started", userId, properties: { value: total } }));
        if (chance(0.75)) {
          const category = cart.reduce(
            (a, p) =>
              cart.filter((x) => x.category === p.category).length >
              cart.filter((x) => x.category === a.category).length
                ? p
                : a,
            cart[0]!,
          ).category;
          steps.push(async (c) => {
            const order = {
              type: "track",
              event: "Order Completed",
              userId,
              messageId: randomUUID(),
              timestamp: now().toISOString(),
              context: { traits: { email } },
              properties: {
                order_id: `FH-${10000 + i * 10 + v}`,
                value: total,
                currency: "USD",
                category,
                products: cart.map((p) => ({ product_id: p.id, price: p.price, quantity: 1 })),
              },
            };
            await expectOk(
              ingest.request("/v1/batch", {
                method: "POST",
                headers: { authorization: `Basic ${btoa(`${c.backend.writeKey}:${c.backend.secret}`)}` },
                body: JSON.stringify({ batch: [order] }),
              }),
            );
            // Some say how they heard, which their clicks don't always agree with (B347).
            if (i % 5 < 2)
              await send({
                type: "track",
                event: "Heard About Us",
                properties: {
                  answer: [
                    "A friend",
                    "Google",
                    "Instagram or Facebook",
                    "A podcast",
                    "YouTube",
                    "A friend",
                    "A podcast",
                  ][i % 7],
                  of: order.messageId,
                },
              })(c);
          });
        }
      }
      steps.forEach((run, n) => actions.push({ at: t0 + n * 40_000, run }));
      d += 2 + Math.floor(rand() * (6 + (1 - keen) * 20));
      if (chance(0.25)) break;
    }
    out.push({ actions });
  }
  return out;
}

const COMPANIES = [
  "Alder Freight",
  "Brightwater Health",
  "Cobalt Foods",
  "Dune Robotics",
  "Eastgate Bank",
  "Fernway Schools",
  "Granite Insurance",
  "Harbor Hotels",
  "Ironbark Energy",
  "Juniper Labs",
  "Kestrel Air",
  "Lakeshore Clinics",
  "Marlow Retail",
  "Nimbus Legal",
  "Oakline Homes",
  "Pinnacle Steel",
  "Quarry Media",
  "Ridgeway Motors",
  "Saltbox Studio",
  "Tidewater Ports",
  "Umber Textiles",
  "Vantage Dental",
  "Westfield Grain",
  "Yarrow Pharma",
];
// Where a business visitor comes from, how many come, and how often one is worth talking to.
const B2B_FROM = [
  {
    share: 0.26,
    good: 0.5,
    page: { url: "?utm_source=linkedin&utm_medium=paid_social&utm_campaign=ops-leaders" },
    campaign: { source: "linkedin", medium: "paid_social", name: "ops-leaders" },
  },
  {
    share: 0.24,
    good: 0.14,
    page: { url: "?utm_source=google&utm_medium=cpc&utm_campaign=workflow-software" },
    campaign: { source: "google", medium: "cpc", name: "workflow-software" },
  },
  {
    share: 0.14,
    good: 0.62,
    page: { url: "?utm_source=webinar&utm_medium=email&utm_campaign=audit-ready" },
    campaign: { source: "webinar", medium: "email", name: "audit-ready" },
  },
  { share: 0.18, good: 0.34, page: { url: "", referrer: "https://www.google.com/" } },
  { share: 0.06, good: 0.4, page: { url: "", referrer: "https://chatgpt.com/" } },
  { share: 0.12, good: 0.3, page: { url: "" } },
] as const;
const B2B_PAGES = ["Home", "Pricing", "Integrations", "Customer stories", "Security", "Product tour", "Compare plans"];

// People at companies look around for weeks. Some ask for a demo, and the CRM takes it from there.
function makeBuyers(days: number) {
  const out: { actions: Action[] }[] = [];
  for (let i = 0; i < days * 5; i++) {
    const name = { first: pick(FIRST), last: pick(LAST) };
    const company = COMPANIES[Math.floor(rand() ** 1.6 * COMPANIES.length)]!;
    const email =
      `${name.first}.${name.last}${i}@${company.toLowerCase().replace(/[^a-z]/g, "")}.example`.toLowerCase();
    const userId = `con_${createHash("sha256").update(email).digest("hex").slice(0, 10)}`;
    let at = rand();
    const from = B2B_FROM.find((f) => (at -= f.share) < 0) ?? B2B_FROM[5];
    const purposes = chance(0.8) ? ["analytics", "marketing"] : ["analytics"];
    const actions: Action[] = [];
    let browser: { cookie: string; anonymousId: string | null; consent: unknown } | undefined;
    let asked = false;
    let d = Math.floor(rand() * days);
    const visits = 1 + Math.floor(rand() ** 2 * 5);
    for (let v = 0; v < visits && d < days; v++) {
      const t0 = start + d * DAY + (8 + Math.floor(rand() * 10)) * 3_600_000 + Math.floor(rand() * 3_600_000);
      const steps: ((c: Ctx) => Promise<void>)[] = [];
      const landing = v === 0 ? from : pick([B2B_FROM[2], B2B_FROM[5], B2B_FROM[5]]);
      const page = {
        url: `http://localhost:8070/${landing.page.url}`,
        ...("referrer" in landing.page && { referrer: landing.page.referrer }),
      };
      const send = (event: Record<string, unknown>) => async (c: Ctx) => {
        const body = {
          ...event,
          anonymousId: browser!.anonymousId,
          messageId: randomUUID(),
          timestamp: now().toISOString(),
          context: { consent: browser!.consent, ...("campaign" in landing && { campaign: landing.campaign }), page },
        };
        await expectOk(
          ingest.request("/v1/batch", {
            method: "POST",
            headers: { ...c.site, cookie: browser!.cookie },
            body: JSON.stringify({ writeKey: c.web, batch: [body] }),
          }),
        );
      };
      if (v === 0)
        steps.push(async (c) => {
          const r = await ingest.request("/v1/consent", {
            method: "POST",
            headers: c.site,
            body: JSON.stringify({ writeKey: c.web, purposes, signals: { cmp: "api", answered: true } }),
          });
          await expectOk(r.clone());
          browser = {
            cookie: r.headers
              .getSetCookie()
              .map((x) => x.split(";")[0])
              .join("; "),
            anonymousId: ((await r.json()) as { anonymousId: string | null }).anonymousId,
            consent: { purposes: ["necessary", ...purposes], signals: { cmp: "api", answered: true } },
          };
        });
      for (const title of [
        v === 0 ? pick(["Home", "Customer stories", "Product tour"]) : pick(B2B_PAGES),
        ...Array.from({ length: Math.floor(rand() * 4) }, () => pick(B2B_PAGES)),
      ])
        steps.push(
          send({
            type: "page",
            name: title,
            properties: { title, path: `/${title.toLowerCase().replace(/ /g, "-")}` },
          }),
        );
      if (!asked && chance(0.16 + v * 0.12)) {
        asked = true;
        steps.push(async (c) => {
          await send({
            type: "identify",
            userId,
            traits: { email, first_name: name.first, last_name: name.last, company },
          })(c);
          await send({ type: "track", event: "Lead Created", userId, properties: { form: "Book a demo" } })(c);
        });
        // The CRM's own news, days and weeks later.
        const crm = (after: number, event: string, properties: object) => {
          const when = t0 + after * DAY;
          if (when < start + days * DAY)
            actions.push({
              at: when,
              run: async (c) =>
                expectOk(
                  ingest.request("/v1/batch", {
                    method: "POST",
                    headers: { authorization: `Basic ${btoa(`${c.backend.writeKey}:${c.backend.secret}`)}` },
                    body: JSON.stringify({
                      batch: [
                        {
                          type: "track",
                          event,
                          userId,
                          messageId: randomUUID(),
                          timestamp: now().toISOString(),
                          context: { traits: { email } },
                          properties,
                        },
                      ],
                    }),
                  }),
                ),
            });
        };
        if (chance(from.good + 0.15)) {
          const q = 1 + rand() * 6;
          crm(q, "Lead Qualified", { stage: "salesqualifiedlead" });
          if (chance(from.good))
            crm(q + 6 + rand() * 20, "Deal Won", {
              deal_id: `D-${1000 + i}`,
              value: 1000 * (3 + Math.floor(rand() ** 2 * 45)),
              currency: "USD",
            });
        }
      }
      steps.forEach((run, n) => actions.push({ at: t0 + n * 50_000, run }));
      d += 2 + Math.floor(rand() * 11);
    }
    out.push({ actions });
  }
  return out;
}

// What the shop's ads would have cost: Google's campaigns, which its visitors' links name, and one
// of Meta's that no link does. Held by a source that reads nothing, so no platform is asked.
async function seedSpend(wsId: string) {
  const ads = [
    { platform: "google", id: "20417", campaign: "Houseplants", channel: "Paid search", perDay: 9 },
    { platform: "google", id: "20655", campaign: "Workflow software", channel: "Paid search", perDay: 74 },
    { platform: "meta", id: "1202", campaign: "Retargeting, all products", channel: "Paid social", perDay: 12 },
  ].filter((a) => (a.campaign === "Workflow software" ? space!.kind !== "shop" : space!.kind !== "leads"));
  await asSystem(db, async (tx) => {
    const [src] = await tx
      .insert(sources)
      .values({
        workspaceId: wsId,
        name: "ads",
        type: "connector",
        module: "csv",
        writeKey: `wk_${randomUUID()}`,
        origins: [],
      })
      .returning({ id: sources.id });
    for (const a of ads)
      await tx.insert(adCosts).values(
        Array.from({ length: days }, (_, i) => {
          const spend = Math.round(a.perDay * (0.6 + rand() * 0.8) * 100) / 100;
          return {
            workspaceId: wsId,
            sourceId: src!.id,
            day: new Date(realNow - i * DAY).toISOString().slice(0, 10),
            campaignId: a.id,
            campaign: a.campaign,
            platform: a.platform,
            channel: a.channel,
            spend,
            currency: "USD",
            clicks: Math.round(spend / (a.perDay > 50 ? 6 : 0.8)),
            impressions: Math.round(spend * 40),
          };
        }),
      );
  });
}

// Store and phone sales from a till's file, by people the site knows and a few it doesn't.
async function seedOffline(wsId: string) {
  // The files arrive now. What is in them happened before.
  at = realNow;
  const known = await asSystem(db, async (tx) => {
    const { rows } = await tx.execute<{ email: string; profile: string; at: string }>(
      sql`select value as email, profile_id as profile, first_seen as at from identifiers where workspace_id = ${wsId} and type = 'email' order by md5(value) limit 26`,
    );
    // Some of them first came by an ad, whose click the demo's visits don't carry.
    for (const [n, x] of rows.slice(0, 14).entries())
      await tx.execute(
        sql`insert into profile_click_ids (workspace_id, profile_id, type, value, captured_at) values (${wsId}, ${x.profile}, ${n % 3 ? "gclid" : "fbclid"}, ${`demo-${n}`}, ${x.at}) on conflict do nothing`,
      );
    return rows;
  });
  const buyers = [
    ...known.map((k) => ({ email: k.email, from: new Date(k.at).getTime() })),
    ...Array.from({ length: 9 }, (_, i) => ({ email: `walk-in-${i + 1}@example.com`, from: realNow - 40 * DAY })),
  ];
  for (const place of ["store", "phone"] as const) {
    const lines = ["Receipt,Email,Date,Amount"];
    for (const [i, x] of buyers.entries()) {
      if ((i % 3 === 0) !== (place === "phone")) continue;
      const sold = x.from + rand() * Math.max(DAY, realNow - x.from - DAY);
      lines.push(
        `${place}-${1000 + i},${x.email},${new Date(Math.min(sold, realNow - 3_600_000)).toISOString()},${(18 + rand() * 140).toFixed(2)}`,
      );
    }
    const spec = {
      type: "track",
      event: "Order Completed",
      offline: place,
      currency: "USD",
      columns: { Receipt: "id", Email: "email", Date: "timestamp", Amount: "amount" },
      basis: { kind: "consent_elsewhere", purposes: ["analytics", "marketing"] },
    };
    await call("POST", "/imports", {
      csv: lines.join("\n"),
      file: place === "store" ? "till-export.csv" : "phone-orders.csv",
      spec,
      confirmed: true,
    });
  }
}

// Money given back on some of the last weeks' orders, a few of them in full.
async function seedRefunds(wsId: string) {
  at = realNow;
  const { rows } = await asSystem(db, (tx) =>
    tx.execute<{ id: string; total: number; at: string }>(
      sql`select distinct on (order_id) order_id as id, (body->'properties'->>'value')::float8 as total, received_at as at from events where workspace_id = ${wsId} and name = 'Order Completed' and order_id is not null and body->'properties'->>'value' is not null and received_at > ${new Date(realNow - 40 * DAY).toISOString()} order by order_id, id`,
    ),
  );
  const lines = ["Refund,Order,Date,Amount,Currency"];
  for (const o of rows.filter((_, i) => i % 14 === 0)) {
    const back = new Date(
      Math.min(new Date(o.at).getTime() + (2 + rand() * 9) * DAY, realNow - 3_600_000),
    ).toISOString();
    lines.push(`R-${o.id},${o.id},${back},${(chance(0.6) ? o.total : o.total / 2).toFixed(2)},USD`);
  }
  const spec = {
    source: "returns",
    type: "track",
    event: "Order Refunded",
    columns: { Refund: "id", Order: "property.order_id", Date: "timestamp", Amount: "amount", Currency: "currency" },
    basis: { kind: "contract", purposes: ["analytics"] },
  };
  await call("POST", "/imports", { csv: lines.join("\n"), file: "returns.csv", spec, confirmed: true });
}

async function expectOk(r: Response | Promise<Response>) {
  const res = await r;
  if (!res.ok) throw new Error(`collector answered ${res.status}: ${await res.text()}`);
}

if (args.add === "spend" || args.add === "offline" || args.add === "refunds") {
  if (args.add === "spend") await seedSpend(ws);
  else if (args.add === "refunds") await seedRefunds(ws);
  else await seedOffline(ws);
  await asSystem(db, (tx) => tx.delete(apiKeys).where(eq(apiKeys.id, k!.id)));
  await db.$client.end();
  process.stdout.write(
    `seeded ${args.add === "spend" ? `${days} days of ad costs` : args.add === "refunds" ? "refunds" : "offline sales"}.\n`,
  );
  process.exit(0);
}

try {
  // Sources: the site the demo shop is, and the shop's backend.
  const { sources: existing } = await call<{ sources: { name: string; type: string; writeKey: string }[] }>(
    "GET",
    "/sources",
  );
  // The demo shop on :8070, by name and by the host the console is opened at.
  const origins = [...new Set(["http://localhost:8070", `http://${new URL(publicUrl).hostname}:8070`])];
  const web =
    existing.find((s) => s.type === "browser") ??
    (await call<{ source: { writeKey: string } }>("POST", "/sources", { name: "web", type: "browser", origins }))
      .source;
  const { source: backend } = await call<{ source: { writeKey: string; secret: string } }>("POST", "/sources", {
    name: online ? "backend" : "crm",
    type: "server",
  });
  if (!adding) await call("PUT", "/connections/warehouse", { module: "postgres", secrets: { url: warehouseUrl } });

  if (adding) await versions.refresh();
  else if (!online)
    await publish((c) => {
      c.plan = {
        "*": { unplanned: "flag" },
        "Lead Created": { conversion: true, properties: { type: "object", properties: { form: { type: "string" } } } },
        "Lead Qualified": {},
        "Deal Won": {
          conversion: true,
          properties: {
            type: "object",
            required: ["value"],
            properties: { deal_id: { type: "string" }, value: { type: "number" }, currency: { type: "string" } },
          },
        },
      };
      c.destinations = {
        events: {
          module: "webhook",
          settings: { url: webhookUrl, headers: {} },
          purposes: ["analytics"],
          enabled: true,
        },
      };
      c.consent = {
        purposes: ["analytics", "marketing", "personalization"],
        adapter: { adapter: "api" },
        gpc: { deny: ["marketing"] },
      };
      c.audiences = {
        "open-leads": {
          name: "Leads not won yet",
          rule: { all: [{ event: "Lead Created", days: 60 }, { not: { event: "Deal Won", days: 60 } }] },
          destinations: [],
        },
        customers: { name: "Customers", rule: { event: "Deal Won", days: 90 }, destinations: [] },
      };
    }, "The first plan, a webhook, and two audiences");
  else
    await publish((c) => {
      c.plan = {
        "*": { unplanned: "flag" },
        "Product Viewed": {
          properties: {
            type: "object",
            required: ["product_id", "price"],
            properties: { product_id: { type: "string" }, category: { type: "string" }, price: { type: "number" } },
          },
        },
        "Product Added": {
          properties: {
            type: "object",
            required: ["product_id"],
            properties: { product_id: { type: "string" }, price: { type: "number" }, quantity: { type: "integer" } },
          },
        },
        "Checkout Started": { properties: { type: "object", properties: { value: { type: "number" } } } },
        "Order Completed": {
          conversion: true,
          properties: {
            type: "object",
            required: ["order_id", "value"],
            properties: {
              order_id: { type: "string" },
              value: { type: "number" },
              currency: { type: "string" },
              category: { type: "string" },
            },
          },
        },
        "Signed Up": {},
      };
      c.destinations = {
        events: {
          module: "webhook",
          settings: { url: webhookUrl, headers: {} },
          purposes: ["analytics"],
          enabled: true,
        },
        warehouse: {
          module: "postgres",
          connection: "warehouse",
          settings: { schema: "olanva" },
          purposes: [],
          enabled: true,
        },
      };
      c.consent = {
        purposes: ["analytics", "marketing", "personalization"],
        adapter: { adapter: "api" },
        gpc: { deny: ["marketing"] },
      };
      c.rollups = { "Order Completed": ["category"] };
      c.audiences = {
        "repeat-buyers": {
          name: "Bought twice or more",
          rule: { event: "Order Completed", days: 60, count: { atLeast: 2 } },
          destinations: [],
        },
        lapsed: {
          name: "Lapsed buyers",
          rule: { all: [{ event: "Order Completed", days: 60 }, { not: { event: "Order Completed", days: 21 } }] },
          destinations: [],
        },
        "cart-left": {
          name: "Left a cart this week",
          rule: { all: [{ event: "Product Added", days: 7 }, { not: { event: "Order Completed", days: 7 } }] },
          destinations: [],
        },
        "plant-people": {
          name: "Plant buyers",
          rule: { event: "Order Completed", days: 60, where: { category: "plants" } },
          destinations: [],
        },
        newsletter: {
          name: "Newsletter readers",
          rule: { trait: "newsletter", op: "equals", value: true },
          destinations: [],
        },
      };
    }, "The shop's first plan, its webhook and warehouse, and five audiences");
  // The warehouse loads from the hour it is first seen (B106).
  await work();

  const shoppers = [...(online ? makeShoppers(days) : []), ...(b2b ? makeBuyers(days) : [])];
  const actions = shoppers.flatMap((s) => s.actions).sort((a, b) => a.at - b.at);
  const site = { origin: "http://localhost:8070", "sec-fetch-site": "same-origin" };
  let day = start;
  let later = false;
  for (const a of actions) {
    while (a.at >= day + DAY) {
      at = day + DAY - 1;
      await work();
      day += DAY;
      // Halfway, the team adds two audiences and a trait from the warehouse.
      if (online && !later && day >= start + Math.floor(days / 2) * DAY) {
        later = true;
        at = day + 9 * 3_600_000;
        await publish((c) => {
          c.traitQueries = {
            ltv: {
              warehouse: "warehouse",
              sql: "select user_id, sum(value) as lifetime_value, count(*) as orders from olanva.order_completed group by user_id",
              match: "user_id",
              every: "1d",
            },
          };
          c.audiences["big-spenders"] = {
            name: "Spent over $150",
            rule: { event: "Order Completed", days: 60, valueSum: { over: 150 } },
            destinations: [],
          };
          c.audiences["vip"] = {
            name: "VIPs",
            rule: { any: [{ trait: "lifetime_value", op: "gte", value: 200 }, { audience: "repeat-buyers" }] },
            destinations: [],
          };
        }, "Spenders and VIPs, with lifetime value from the warehouse");
      }
    }
    at = a.at;
    await a.run({ site, web: web.writeKey, backend });
  }
  at = realNow;
  await work();
  await runTraitQueries({ db, versions, catalogue, now, secretKey, fetch: vendor });
  await work();
  await evaluateAudiences({ db, versions, now });

  if (!adding) {
    // Left as a draft for you to review: Meta, with a token that is not real.
    await call("PUT", "/connections/meta", { module: "meta", secrets: { accessToken: "EAAB-seed-token-not-real" } });
    const d = await call<{ revision: number; config: Config }>("GET", "/draft");
    d.config.destinations["meta"] = {
      module: "meta",
      connection: "meta",
      settings: { pixelId: "1234567890" },
      purposes: ["marketing"],
      enabled: true,
    };
    await call("PUT", "/draft", { config: d.config, revision: d.revision });
  }

  if (args.add !== "leads") await seedSpend(ws);
  await addFacts(process.env["DATABASE_URL"]!, ws);
  process.stdout.write(
    `seeded ${shoppers.length} people over ${days} days, ${actions.length} calls to the collector.${adding ? "" : " Meta waits in the draft."}\n`,
  );
} finally {
  await asSystem(db, (tx) => tx.delete(apiKeys).where(eq(apiKeys.id, k!.id)));
  await db.$client.end();
}
