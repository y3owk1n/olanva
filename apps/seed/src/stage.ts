// The collector, API and worker in this process, on a clock the seed moves, and the workspace it fills.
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
  newSecret,
  sources,
  workspaces,
  type Db,
} from "@olanva/db";
import { catalogue } from "@olanva/catalogue";
import { createIngest } from "@olanva/ingest";
import {
  deliverDue,
  evaluateAudiences,
  flushRawLog,
  routeBatch,
  checkAlerts,
  sendMarks,
  runTraitQueries,
  runWarehouses,
  VersionCache,
} from "@olanva/worker";
import { and, eq, max } from "drizzle-orm";
import pg from "pg";

const { values: args } = parseArgs({
  options: {
    workspace: { type: "string" },
    days: { type: "string", default: "60" },
    add: { type: "string" },
    empty: { type: "boolean" },
  },
});
const workspace = args.workspace;
// Set up and with no traffic, as pnpm dev makes the first one.
export const empty = args.empty === true;
const asked = empty ? 1 : Number(args.days);
if (!workspace || !Number.isInteger(asked) || asked < 1 || asked > 85)
  fail("usage: seed --workspace <id> [--days 1-85] [--add leads|spend|ads|offline|refunds|recent|more|features]");
if (
  args.add !== undefined &&
  !["leads", "spend", "ads", "offline", "refunds", "recent", "more", "features"].includes(args.add)
)
  fail("--add takes leads, spend, ads, offline, refunds, recent, more or features");
export const ws = workspace;
export const add = args.add;
export const adding = add !== undefined;

function env(name: string): string {
  const v = process.env[name];
  if (!v) fail(`${name} is not set. Run with dev.env's settings, as pnpm seed does`);
  return v;
}
function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

export const DAY = 86_400_000;
export const realNow = Date.now();
const databaseUrl = env("DATABASE_URL");
export const db: Db = connect(databaseUrl);
const secretKey = readKey(env("OLANVA_SECRET_KEY"));
export const publicUrl = env("OLANVA_PUBLIC_URL");
// Where the demo sites are opened, when it is not by this machine's own name.
export const site = (process.env["OLANVA_DEMO_URL"] ?? "http://localhost:8070").replace(/\/$/, "");
export const webhookUrl = process.env["OLANVA_SEED_WEBHOOK"] ?? "http://localhost:8070/hook";
export const warehouseUrl = Object.assign(new URL(databaseUrl), { pathname: "/olanva_wh" }).toString();
const s3 = new S3Client({
  endpoint: env("S3_ENDPOINT"),
  forcePathStyle: true,
  region: process.env["S3_REGION"] ?? "us-east-1",
});
const bucket = env("S3_BUCKET");

const [version] = await asSystem(db, (tx) =>
  tx
    .select({ n: max(configVersions.version) })
    .from(configVersions)
    .where(eq(configVersions.workspaceId, ws)),
);
// How many times its config was published. Once and no more is as pnpm dev left it.
export const versionsBefore = version?.n ?? 0;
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
  tx
    .select({
      kind: workspaces.kind,
      buyers: workspaces.buyers,
      currency: workspaces.currency,
      margin: workspaces.margin,
    })
    .from(workspaces)
    .where(eq(workspaces.id, ws)),
);
export const { kind, buyers, margin } = space!;
// What it charges and pays in, whatever its reports are in. The school is in Britain.
export const currency = kind === "leads" && buyers === "people" ? "GBP" : "USD";
export const online = kind !== "leads" && (!adding || add === "recent" || add === "more");
export const leads = add === "leads" || (kind !== "shop" && add !== "more");

// recent goes on from the day of the last run, which filled up to the day before it, so a demo left for a while
// is up to date again. Every run writes ad costs up to its own day, and nobody else writes to that source.
const day = (at: number) => Math.floor(at / DAY);
const [last] = await asSystem(db, (tx) =>
  tx
    .select({ day: max(adCosts.day) })
    .from(adCosts)
    .innerJoin(sources, eq(sources.id, adCosts.sourceId))
    .where(and(eq(adCosts.workspaceId, ws), eq(sources.name, "ads"))),
);
const since = last?.day ? day(realNow) - day(Date.parse(last.day)) : asked;
if (last?.day && !adding) fail(`workspace ${ws} has traffic already. Add to it with --add recent or --add more`);
export const days = add === "recent" ? Math.min(85, since) : asked;
export const start = (day(realNow) - days) * DAY;
// Other people than the runs before had.
export const run = add === "recent" ? day(start) * 1000 : add === "more" ? 500_000 : 0;
// Moved on by whoever runs the days.
export const clock = { at: start };
export const now = () => new Date(clock.at);

if (add === "leads" && kind === "shop")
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
  if (!badDays.has(Math.floor(clock.at / DAY) * DAY)) return new Response(null, { status: 200 });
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

export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await api.request(`/api/v1/w/${ws}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

// The workspace's own backend or CRM, with a secret of this run's, as a kept one is never shown again.
export async function backendOf(name: string): Promise<{ writeKey: string; secret: string }> {
  const [had] = await asSystem(db, (tx) =>
    tx
      .select()
      .from(sources)
      .where(and(eq(sources.workspaceId, ws), eq(sources.name, name), eq(sources.type, "server"))),
  );
  if (!had)
    return (await call<{ source: { writeKey: string; secret: string } }>("POST", "/sources", { name, type: "server" }))
      .source;
  const secret = newSecret();
  await asSystem(db, (tx) =>
    tx
      .update(sources)
      .set({ secretHash: hashSecret(secret) })
      .where(eq(sources.id, had.id)),
  );
  return { writeKey: had.writeKey, secret };
}

// Looks for what an alert would tell of today.
export const lookForAlerts = () => checkAlerts({ db, now, secretKey, fetch: vendor });

// A call to the collector, as a browser or a server makes it.
export const collect = async (path: string, init: RequestInit): Promise<Response> => ingest.request(path, init);

export async function publish(change: (c: Config) => void, note: string) {
  const d = await call<{ revision: number; config: Config }>("GET", "/draft");
  change(d.config);
  await call("PUT", "/draft", { config: d.config, revision: d.revision });
  await call("POST", "/publish", { note });
  await versions.refresh();
}

// What the worker does between days: route the queue, deliver what is due, and load the warehouse.
export async function work() {
  await versions.refresh();
  while ((await sendMarks({ db, now })) > 0);
  while ((await routeBatch({ db, versions, catalogue, now })) > 0);
  while ((await deliverDue({ db, versions, catalogue, now, secretKey, fetch: vendor })) > 0);
  while ((await flushRawLog({ db, s3, bucket, instance: "seed" })) > 0);
  await runWarehouses({ db, versions, catalogue, now, secretKey, s3, bucket });
}

// Traits from the warehouse, then who is in each audience.
export async function countPeople() {
  await runTraitQueries({ db, versions, catalogue, now, secretKey, fetch: vendor });
  await work();
  await evaluateAudiences({ db, versions, now });
}

export async function close() {
  await asSystem(db, (tx) => tx.delete(apiKeys).where(eq(apiKeys.id, k!.id)));
  await db.$client.end();
}

// What was published today counts from the first day, or the days before it would have no config.
export async function liveFromTheStart() {
  await asSystem(db, (tx) =>
    tx
      .update(configVersions)
      .set({ publishedAt: new Date(start) })
      .where(and(eq(configVersions.workspaceId, ws), eq(configVersions.version, 1))),
  );
}
