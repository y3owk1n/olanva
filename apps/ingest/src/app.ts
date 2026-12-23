import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  browserPlan,
  check,
  decryptSecrets,
  identifiersOf,
  identityRules,
  pageRules,
  personalPaths,
  configSchema,
  consentPolicy,
  EMPTY_CONFIG,
  type Config,
} from "@olanva/config";
import { granted, type Policy } from "@olanva/consent";
import { clickParams } from "@olanva/platforms";
import { clientIp, within, parseCookies, PRIVATE_RANGES, vendorCookies, type IpOptions } from "@olanva/cookies";
import { cleanEvent, deriveEventId, uuidv7 } from "@olanva/ids";
import { connectors, pageParts, type SourceEvent } from "@olanva/sources";
import { browserParts, catalogue } from "@olanva/destinations";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { auth as basicAuth } from "hono/utils/basic-auth";
import {
  access,
  asSystem,
  CAN,
  configVersions,
  idHash,
  connections,
  cspReports,
  sourceDays,
  sourceRejections,
  sourceState,
  drafts,
  hashSecret,
  inWorkspace,
  ingestQueue,
  receipts,
  shortLinkDays,
  shortLinks,
  sources,
  taggerSessions,
  type Db,
  type Tx,
} from "@olanva/db";
import { batchSchema, connectorEventSchema, eventSchema, newEventId, pathTypes, type Event } from "@olanva/spec";
import { isbot } from "isbot";
import { fromCodes, withCampaigns } from "./chat.js";
import { countryOf } from "./country.js";
import { Writer } from "./writer.js";
import {
  clicksOf,
  consentCookie,
  cookie,
  idCookie,
  readCookies,
  sessionOf,
  touch,
  withClicks,
  withClicksOf,
} from "./identity.js";
import { familiesOf, openPass, passOf, type Family } from "./sites.js";

// ip: which proxies' X-Forwarded-For to believe (OLANVA_TRUSTED_PROXIES).
// secretKey: OLANVA_SECRET_KEY, to read a connector's signing secret (D19).
// cacheMs: how long a source and the published config are taken as unchanged.
// fetch: how an ad's campaign is asked for (B355).
// dropBots: leave out what bots send. Off, so a test's own browser counts.
// perSource: the most events a second one source may send this process, over any ten seconds. None by default.
export type IngestOptions = {
  now?: () => Date;
  ip?: IpOptions;
  secretKey?: Buffer;
  cacheMs?: number;
  perSource?: number;
  dropBots?: boolean;
  fetch?: typeof fetch;
};
type Published = {
  config: Config;
  version: number;
  policy: Policy;
  families: Family[];
  pages: PageSource[];
  carry: string[];
  clicks: string[];
  at: number;
};
// A source whose script runs on the sites (D60).
type PageSource = { id: string; module: string; settings: unknown };
// configs: the published config per workspace, parsed once a version so plan schemas compile once (D15).
type Deps = {
  db: Db;
  now: () => Date;
  ip: IpOptions;
  configs: Map<string, Published>;
  sources: Map<string, { source: Source | undefined; at: number }>;
  cacheMs: number;
  reading: Map<string, Promise<unknown>>;
  writer: Writer;
  dropBots: boolean;
  pace?: Pace;
  secretKey?: Buffer;
};

export { PRIVATE_RANGES };

// B303: each source gets so many events a second, and what it doesn't use is saved up for ten seconds,
// so a burst is fine and a runaway loop on one site can't fill the queue for the rest.
class Pace {
  readonly #left = new Map<string, { n: number; at: number }>();
  constructor(readonly perSecond: number) {}
  // Seconds to wait, or 0 when these may come in.
  wait(source: string, events: number): number {
    const at = performance.now();
    const most = this.perSecond * 10;
    const had = this.#left.get(source) ?? { n: most, at };
    const n = Math.min(most, had.n + ((at - had.at) / 1000) * this.perSecond);
    // A batch larger than could ever be saved up comes in once all of it has been.
    const ok = n >= Math.min(events, most);
    this.#left.set(source, { n: ok ? n - events : n, at });
    return ok ? 0 : Math.max(1, Math.ceil((Math.min(events, most) - n) / this.perSecond));
  }
}

// The TCP peer under @hono/node-server. Absent in app.request tests.
const peerOf = (c: Context): string | undefined => {
  const env = c.env as
    | {
        incoming?: { socket?: { remoteAddress?: string } };
        server?: { incoming?: { socket?: { remoteAddress?: string } } };
      }
    | undefined;
  return (env?.server ?? env)?.incoming?.socket?.remoteAddress;
};

// Segment's limits: 500 KB a batch, 32 KB an event.
const MAX_BATCH_BYTES = 500 * 1024;
const MAX_EVENT_BYTES = 32 * 1024;

type Source = typeof sources.$inferSelect;

function sha256(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

// The source of a write key, known for a moment, so a busy one isn't asked for with every request. A
// change to it takes that long to count.
async function sourceOf(deps: Deps, writeKey: string): Promise<Source | undefined> {
  const now = performance.now();
  const hit = deps.sources.get(writeKey);
  if (hit && now - hit.at < deps.cacheMs) return hit.source;
  const source = await shared(
    deps,
    `source ${writeKey}`,
    async () =>
      (
        await asSystem(deps.db, (tx) =>
          tx
            .select()
            .from(sources)
            .where(and(eq(sources.writeKey, writeKey), isNull(sources.removedAt))),
        )
      )[0],
  );
  // Made up keys never push out the real ones for long.
  if (deps.sources.size >= 10_000) deps.sources.clear();
  deps.sources.set(writeKey, { source, at: now });
  return source;
}

async function authenticate(deps: Deps, req: Request, bodyWriteKey: unknown): Promise<Source | undefined> {
  const creds = basicAuth(req);
  const writeKey = creds?.username || (typeof bodyWriteKey === "string" ? bodyWriteKey : undefined);
  if (!writeKey) return undefined;
  // The write key is what tells us the workspace, so this lookup spans them.
  const source = await sourceOf(deps, writeKey);
  // A connector's events come only through its own route, never by write key (D27).
  if (!source || source.type === "connector") return undefined;
  if (source.type === "server" && source.auth === "secret") {
    if (!source.secretHash || !creds?.password) return undefined;
    if (!timingSafeEqual(sha256(creds.password), Buffer.from(source.secretHash, "hex"))) return undefined;
  }
  return source;
}

// The workspace's published config, or the empty one before the first publish.
async function published(deps: Deps, workspaceId: string): Promise<Published> {
  const known = deps.configs.get(workspaceId);
  if (known && performance.now() - known.at < deps.cacheMs) return known;
  return shared(deps, `config ${workspaceId}`, () => readPublished(deps, workspaceId));
}

// Requests that miss the same thing at once ask for it once.
function shared<T>(deps: Deps, key: string, read: () => Promise<T>): Promise<T> {
  if (!deps.cacheMs) return read();
  const on = deps.reading.get(key) as Promise<T> | undefined;
  if (on) return on;
  const mine = read().finally(() => deps.reading.delete(key));
  deps.reading.set(key, mine);
  return mine;
}

// Left off the page when its plugin isn't loaded or its settings no longer fit.
function pageSource(s: Pick<Source, "id" | "module" | "settings">): PageSource[] {
  const module = connectors[s.module ?? ""];
  if (module?.kind !== "page") return [];
  try {
    const settings = module.settings.safeParse(s.settings);
    return settings.success ? [{ id: s.id, module: module.name, settings: settings.data }] : [];
  } catch {
    // A plugin that can't be asked right now (B287).
    return [];
  }
}

// Apps whose orders carry the visitor's id from the page (B373).
const CARRIED = new Set(["shopify", "stripe"]);

// The click ids kept for a workspace: every platform's, and those of the tools it sends to, as a plugin's may be
// one no other tool knows (B381).
const clicksFor = (config: Config): string[] => [
  ...new Set([
    ...clickParams,
    ...Object.values(config.destinations).flatMap((d) =>
      d.enabled ? (catalogue[d.module]?.match?.clickIds ?? []) : [],
    ),
  ]),
];

async function readPublished(deps: Deps, workspaceId: string): Promise<Published> {
  return inWorkspace(deps.db, workspaceId, async (tx) => {
    const where = eq(configVersions.workspaceId, workspaceId);
    const [v] = await tx
      .select({ version: configVersions.version })
      .from(configVersions)
      .where(where)
      .orderBy(desc(configVersions.version))
      .limit(1);
    const version = v?.version ?? 0;
    const all = await tx
      .select({
        id: sources.id,
        type: sources.type,
        origins: sources.origins,
        module: sources.module,
        settings: sources.settings,
        pausedAt: sources.pausedAt,
      })
      .from(sources)
      .where(
        and(
          eq(sources.workspaceId, workspaceId),
          isNull(sources.removedAt),
          inArray(sources.type, ["browser", "connector"]),
        ),
      )
      .orderBy(sources.id);
    const families = familiesOf(all.flatMap((s) => (s.type === "browser" ? s.origins : [])));
    const pages = all.filter((s) => !s.pausedAt).flatMap(pageSource);
    const carry = [
      ...new Set(all.flatMap((s) => (!s.pausedAt && s.module && CARRIED.has(s.module) ? [s.module] : []))),
    ];
    const hit = deps.configs.get(workspaceId);
    if (hit?.version === version) {
      Object.assign(hit, { families, pages, carry, clicks: clicksFor(hit.config), at: performance.now() });
      return hit;
    }
    const [row] = version
      ? await tx
          .select({ body: configVersions.body })
          .from(configVersions)
          .where(sql`${where} and ${configVersions.version} = ${version}`)
      : [];
    const config = row ? configSchema.parse(row.body) : EMPTY_CONFIG;
    const out = {
      config,
      version,
      policy: consentPolicy(config),
      families,
      pages,
      carry,
      clicks: clicksFor(config),
      at: performance.now(),
    };
    deps.configs.set(workspaceId, out);
    return out;
  });
}

// B330: the domain this site's cookies are shared on. Only for a page posting to its own site, as the
// browser says it is, since one set for another domain is dropped.
function domainOf(c: Context, families: Family[]): string | undefined {
  const name =
    c.req.header("sec-fetch-site") === "same-origin" ? URL.parse(c.req.header("origin") ?? "")?.hostname : undefined;
  return name === undefined ? undefined : families.find((f) => f.hosts.includes(name))?.domain;
}

const gpcOn = (c: Context) => c.req.header("sec-gpc") === "1";

// GPC is the visitor opting out of what gpc.deny names (B54, D31).
const withGpc = (policy: Policy, signals: Record<string, any> = {}) => ({
  ...signals,
  gpc: true,
  optedOut: [...new Set([...(Array.isArray(signals["optedOut"]) ? signals["optedOut"] : []), ...policy.gpc.deny])],
});

// A browser batch: GPC applied to each event's consent (B54), and the session and click ids
// of the identity cookie on the events that carry its id (B6, B10). The response refreshes
// the cookie (B5).
async function fromBrowser(deps: Deps, c: Context, source: Source, events: (Event & { messageId: string })[]) {
  const { policy, families } = await published(deps, source.workspaceId);
  const gpc = gpcOn(c);
  const domain = domainOf(c, families);
  const { id, consent, clear, others } = readCookies(c.req.header("cookie"), domain);
  const now = deps.now().getTime();
  const seen = id && consent?.p.includes(policy.identity.purpose) ? touch(id, now) : undefined;
  const clicks = seen && consent!.p.includes(policy.identity.clickIds.purpose) ? clicksOf(seen, now) : undefined;
  // The request's context, as fromRequest takes it for a backend (B20).
  const ip = clientIp((n) => c.req.header(n), peerOf(c), deps.ip);
  const userAgent = c.req.header("user-agent");
  const cookies = vendorCookies(parseCookies(c.req.header("cookie")));
  const request = {
    ...(ip && { ip }),
    ...(userAgent && { userAgent }),
    ...(Object.keys(cookies).length && { cookies }),
  };
  const country = countryOf((n) => c.req.header(n), ip);
  // Events are otherwise kept as sent (B2).
  for (const e of events) {
    if (Object.keys(request).length) e.context = { ...request, ...(e.context as object) };
    if (country)
      e.context = {
        ...e.context,
        location: { country, ...((e.context as { location?: object } | undefined)?.location ?? {}) },
      };
    const ctx = e.context as Record<string, any> | undefined;
    if (Array.isArray(ctx?.["consent"]?.purposes)) {
      const { at: _, ...c } = ctx!["consent"];
      const purposes = granted(policy, c.purposes, gpc);
      // When the visitor gave this answer, from ol_consent, so a CMP replaying a stored answer on
      // a later page does not outdate a newer choice made elsewhere (D31).
      const at = consent && consent.p.join() === purposes.join() ? new Date(consent.t).toISOString() : undefined;
      ctx!["consent"] = { ...c, purposes, ...(gpc && { signals: withGpc(policy, c.signals) }), ...(at && { at }) };
    }
    if (seen && e.anonymousId === seen.a && !ctx?.["ephemeral"])
      e.context = { ...ctx, session: sessionOf(seen), ...clicks };
    // From the SDK (it always sends consent), an id the browser did not send back as ol_id was
    // never kept (cookies blocked, or a proxy that drops them). It is the page's own and not a
    // visitor (B5, B134). Other clients keep their own ids.
    else if (ctx?.["consent"] && e.anonymousId && !ctx["ephemeral"]) e.context = { ...ctx, ephemeral: true };
  }
  if (!seen) return;
  c.header("set-cookie", idCookie(seen, domain), { append: true });
  // Moved from the host alone to the shared domain. Another id there waits for the page's next answer,
  // which joins the two, and the consent kept there is moved then too.
  if (!others.length) for (const v of clear) if (v.startsWith("ol_id=")) c.header("set-cookie", v, { append: true });
}

// B315: whose events count for nothing: a crawler, a monitor or a script, which has no money to spend,
// and the workspace's own people at an address it named.
function leftOut(deps: Deps, c: Context, source: Source): "bots" | "own" | undefined {
  if (deps.dropBots && isbot(c.req.header("user-agent") ?? "bot")) return "bots";
  const ip = source.ignore.length ? clientIp((n) => c.req.header(n), peerOf(c), deps.ip) : undefined;
  return ip && within(ip, source.ignore) ? "own" : undefined;
}

function tooMany(deps: Deps, c: Context, source: Source, events: number): Response | undefined {
  const wait = deps.pace?.wait(source.id, events) ?? 0;
  return wait
    ? c.json({ error: "this source is sending too many events" }, 429, { "retry-after": String(wait) })
    : undefined;
}

async function accept(deps: Deps, c: Context, writeKey: unknown, raws: unknown[], sentAt?: unknown): Promise<Response> {
  const db = deps.db;
  const source = await authenticate(deps, c.req.raw, writeKey);
  if (!source) return c.json({ error: "unknown write key or bad secret" }, 401);
  // Browser sources take events only from their own sites (B3).
  // B345: taken and dropped, so nothing that sends keeps trying or gives up on this address.
  if (source.pausedAt) return c.json({ ok: true });
  if (source.type === "browser" && !source.origins.includes(c.req.header("origin") ?? "")) {
    await turnedAway(deps, source, c.req.header("origin"));
    return c.json({ error: "origin not allowed for this source" }, 403);
  }

  const over = tooMany(deps, c, source, raws.length);
  if (over) return over;
  // Told it went well, as one that is refused tries again.
  if (source.type === "browser") {
    const kind = leftOut(deps, c, source);
    if (kind) {
      await inWorkspace(db, source.workspaceId, (tx) =>
        tx
          .insert(sourceDays)
          .values({
            workspaceId: source.workspaceId,
            sourceId: source.id,
            day: deps.now().toISOString().slice(0, 10),
            [kind]: raws.length,
          })
          .onConflictDoUpdate({
            target: [sourceDays.sourceId, sourceDays.day],
            set: { [kind]: sql`${sourceDays[kind]} + ${raws.length}` },
          }),
      );
      return c.json({ ok: true });
    }
  }

  const events: Event[] = [];
  for (const [index, raw] of raws.entries()) {
    if (Buffer.byteLength(JSON.stringify(raw)) > MAX_EVENT_BYTES)
      return c.json({ error: "event too large", index }, 400);
    const parsed = eventSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "invalid event", index, issues: parsed.error.issues }, 400);
    // B286: the same id the browser SDK derives (D8), for a server that has no SDK to do it.
    const { dedupKey, ...event } = parsed.data as Event & { dedupKey?: unknown };
    if (dedupKey === undefined) events.push(parsed.data);
    else if (typeof dedupKey !== "string" || !dedupKey || dedupKey.length > 200)
      return c.json({ error: "dedupKey is text of 1 to 200 characters", index }, 400);
    else
      events.push({
        ...event,
        messageId:
          event.messageId ??
          deriveEventId(source.workspaceId, event.type === "track" ? String(event["event"]) : event.type, dedupKey),
      });
  }
  await enqueue(deps, c, source, onTime(events, sentAt, deps.now()));
  return c.json({ ok: true });
}

// B364: a visitor's clock can be wrong by days, and an ad tool refuses what seems too old or hasn't
// happened. The sender says when it sent this, so how far off its clock is, is known.
const OFF = 60_000;
function onTime(events: Event[], sentAt: unknown, now: Date): Event[] {
  const sent = typeof sentAt === "string" ? Date.parse(sentAt) : Number.NaN;
  const off = now.getTime() - sent;
  const by = Math.abs(off) > OFF ? off : 0;
  return events.map((e) => {
    const at = typeof e.timestamp === "string" ? Date.parse(e.timestamp) : Number.NaN;
    if (Number.isNaN(at) || (!by && at <= now.getTime())) return e;
    return { ...e, timestamp: new Date(Math.min(at + by, now.getTime())).toISOString() };
  });
}

// A zero character, or half of a character that takes two, as JSON.stringify writes them.
const BROKEN = /\\u(0000|d[89a-f])/i;
const fixed = (s: string) => s.replaceAll("\0", "").toWellFormed();
function mended(v: unknown): unknown {
  if (typeof v === "string") return fixed(v);
  if (Array.isArray(v)) return v.map(mended);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [fixed(k), mended(x)])) : v;
}

// Queues events from a source: dedup, the plan's verdict, the raw log and the tail (B1, B4, B7).
// Connector events come here already mapped (D27). also: more work in the same transaction, as a
// pull's cursor, kept only if the events are (B183).
async function enqueue(
  deps: Deps,
  c: Context | undefined,
  source: Source,
  events: Event[],
  also?: (tx: Tx, fresh: number) => Promise<void>,
): Promise<void> {
  const receivedAt = deps.now();
  const rcv = receivedAt.toISOString();
  // Repeats inside one batch count once.
  const byId = new Map<string, Event & { messageId: string }>();
  for (const e of events) {
    const event = {
      ...(cleanEvent(e as { context?: Record<string, unknown>; properties?: Record<string, unknown> }) as Event),
      messageId: e.messageId ?? newEventId(),
    };
    // Only the collector says an event came from a connected app (B186, B187), or that two ids are one
    // visitor's (B330).
    if (source.type !== "connector" && event.context && ("connector" in event.context || "sameAs" in event.context)) {
      const { connector: _, sameAs: __, ...context } = event.context;
      event.context = context;
    }
    if (!byId.has(event.messageId)) byId.set(event.messageId, event);
  }
  if (source.type === "browser" && c) await fromBrowser(deps, c, source, [...byId.values()]);
  // Text Postgres can't hold would fail the write every time the site tried again.
  for (const [id, e] of byId)
    if (BROKEN.test(JSON.stringify(e))) byId.set(id, mended(e) as Event & { messageId: string });
  // The plan's verdict on each event (D15). A violation never fails the request.
  const { config, pages } = await published(deps, source.workspaceId);
  // B340: which of the workspace's page sources tracked it. A page can say anything, so only one it has.
  const viaOf = (e: Event) =>
    source.type === "browser" ? pages.find((p) => p.id === e.context?.["via"])?.id : undefined;
  // Each event's identifiers, hashed, for suppression (B91) and its raw log key (D12).
  const rules = identityRules(config);
  const hashed = (e: Event) => {
    const ids = identifiersOf(e, rules, source.country ?? undefined);
    // The identifier the router resolves the event by (D13), so a line belongs to the person
    // its event does, even on a shared device. An event naming nobody (a page-scoped id only)
    // shares the day's key, as no erasure can find it.
    const a = ids[0] ?? { type: "day", value: rcv.slice(0, 10) };
    return {
      hashes: ids.map((i) => idHash(i.type, i.value)),
      anchor: { type: a.type, value: idHash(a.type, a.value) },
    };
  };

  const ownOrigin = source.type === "browser" ? c?.req.header("sec-fetch-site") === "same-origin" : null;
  const job = {
    source,
    receivedAt,
    ownOrigin,
    events: [...byId.values()].map((event) => ({
      event,
      via: viaOf(event),
      verdict: check(config.plan, event),
      personal: personalPaths(config.plan, event),
      ...hashed(event),
    })),
  };
  if (also) await deps.writer.write([job], also);
  else await deps.writer.add(job);
}

// Bodies come as JSON whatever the content type (analytics.js sends text/plain).
async function readJson(c: Context): Promise<unknown> {
  return c.req.json().catch(() => undefined);
}

// The SDK core. The script reads its write key and path from its own src (B8).
const sdk = readFileSync(fileURLToPath(import.meta.resolve("@olanva/browser/sdk.js")), "utf8");
const tagger = readFileSync(fileURLToPath(import.meta.resolve("@olanva/browser/tagger.js")), "utf8");

// Prebuilt browser parts by file, read once (D16). Each is in its own package, a plugin's at a
// path of its version, so an upgrade reads the new file (D30).
const partCache = new Map<string, string>();
function part(module: string): string {
  const path = browserParts.get(module) ?? pageParts.get(module);
  if (!path) throw new Error(`${module} has no browser part`);
  let js = partCache.get(path);
  if (js === undefined) {
    js = readFileSync(path, "utf8");
    partCache.set(path, js);
  }
  return js;
}

const receiptsSchema = z.object({
  writeKey: z.string(),
  receipts: z
    .array(
      z.object({
        eventId: z.string().min(1).max(200),
        destination: z.string().min(1).max(63),
        outcome: z.enum(["fired", "failed"]),
        error: z.string().max(500).optional(),
      }),
    )
    .max(500),
  // B133: hosts a destination's part uses that the site's CSP blocked.
  csp: z
    .array(
      z.object({
        destination: z.string().min(1).max(63),
        host: z.string().min(1).max(253),
        directive: z.string().min(1).max(40),
      }),
    )
    .max(50)
    .optional(),
});

const consentSchema = z.object({
  writeKey: z.string(),
  purposes: z.array(z.string().max(40)).max(50),
  signals: z.record(z.string(), z.unknown()).optional(),
  // The landing URL's click ids (B10).
  clickIds: z.record(z.string(), z.string().max(500)).optional(),
  // What a link from another of the business's domains carried (B330).
  from: z.string().max(8000).optional(),
  // The person signed out, so whoever is here next is someone else (B358).
  fresh: z.boolean().optional(),
});

// collect.shop.com gives shop.com. An address or a bare name keeps its cookies host only.
function parentDomain(host: string): string | undefined {
  const name = host.replace(/:\d+$/, "");
  const labels = name.split(".");
  if (labels.length < 3 || /^[\d.]+$/.test(name) || name.includes("[")) return undefined;
  return labels.slice(1).join(".");
}

export function createIngest(db: Db, opts: IngestOptions = {}): Hono {
  const deps: Deps = {
    db,
    now: opts.now ?? (() => new Date()),
    ip: opts.ip ?? { trusted: PRIVATE_RANGES },
    configs: new Map(),
    sources: new Map(),
    reading: new Map(),
    cacheMs: opts.cacheMs ?? 0,
    writer: new Writer(db, opts.cacheMs ?? 0),
    dropBots: opts.dropBots ?? false,
    ...(opts.perSource && { pace: new Pace(opts.perSource) }),
    ...(opts.secretKey && { secretKey: opts.secretKey }),
  };
  const app = new Hono();

  // D4, B229: a browser source's own subdomain, for a site that can't forward a path. Only there
  // does the collector answer another origin, and only the source's own sites. Cookies set there
  // go to the parent domain, so the site's server reads them too.
  // The whole set is read every 30 seconds, as the host comes from the request.
  let hosts: { at: number; origins: Map<string, string[]> } | undefined;
  const viaHost = async (host: string) => {
    if (!hosts || deps.now().getTime() - hosts.at >= 30_000) {
      const rows = await asSystem(db, (tx) =>
        tx
          .select({ host: sources.collectHost, origins: sources.origins })
          .from(sources)
          .where(and(isNotNull(sources.collectHost), isNull(sources.removedAt), eq(sources.type, "browser"))),
      );
      hosts = { at: deps.now().getTime(), origins: new Map(rows.map((r) => [r.host!, r.origins])) };
    }
    return hosts.origins.get(host);
  };
  app.use("/v1/*", async (c, next) => {
    const origin = c.req.header("origin");
    const host = (c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "").toLowerCase();
    if (!origin || !host || !(await viaHost(host))?.includes(origin)) return next();
    const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", vary: "Origin" };
    if (c.req.method === "OPTIONS")
      return c.body(null, 204, {
        ...cors,
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type, authorization",
        "access-control-max-age": "600",
      });
    await next();
    for (const [k, v] of Object.entries(cors)) c.res.headers.set(k, v);
    const domain = parentDomain(host);
    const set = c.res.headers.getSetCookie();
    if (domain && set.length) {
      c.res.headers.delete("set-cookie");
      for (const v of set) c.res.headers.append("set-cookie", `${v}; Domain=${domain}`);
    }
  });

  // The script for a write key, or nothing for one nobody has. Every page of a site asks for it, so it
  // is put together and compressed once for all who ask within a moment.
  type Script = { body: string; zipped: Buffer; etag: string; at: number };
  const scripts = new Map<string, Script>();
  const scriptOf = async (key: string): Promise<Script | undefined> => {
    const had = scripts.get(key);
    if (had && performance.now() - had.at < deps.cacheMs) return had;
    const source = await sourceOf(deps, key);
    if (!source) return undefined;
    // Without the client none of the site's pixels load either (B345).
    if (source.pausedAt) {
      const body = "/* olanva: paused */\n";
      return { body, zipped: gzipSync(body), etag: '"paused"', at: performance.now() };
    }
    // The parts this source's published destinations run on the page, then the core (B11, B120).
    const { config: published_, policy, families, pages, carry, clicks } = await published(deps, source.workspaceId);
    const plugins = source.type === "browser" ? pages : [];
    const destinations = source.type === "browser" ? browserPlan(published_, catalogue) : [];
    const parts = [...new Set([...destinations, ...plugins].map((d) => d.module))].map(part);
    const rules = source.type === "browser" ? pageRules(published_) : [];
    const formFields = source.type === "browser" ? await visitorFields(db, source.workspaceId) : [];
    const config = JSON.stringify(
      JSON.stringify({
        workspaceId: source.workspaceId,
        destinations,
        consent: policy,
        rules,
        formFields,
        clicks,
        ...(carry.length && { carry }),
        ...(plugins.length && { plugins }),
        ...(families.length > 1 && { sites: families.map((f) => f.hosts) }),
        ...(source.currency && { currency: source.currency }),
      }),
    );
    const body = [...parts, sdk.replace(/(["'`])%%OLANVA_CONFIG%%\1/, () => config)].join("\n");
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    const at = performance.now();
    const made = had?.etag === etag ? { ...had, at } : { body, zipped: gzipSync(body), etag, at };
    scripts.set(key, made);
    return made;
  };
  app.get("/v1/sdk.js", async (c) => {
    const key = c.req.query("k") ?? "";
    const type = { "content-type": "text/javascript; charset=utf-8" };
    const script = await shared(deps, `script ${key}`, () => scriptOf(key));
    if (!script) return c.body(`/* olanva: unknown write key ${JSON.stringify(key)} */\n`, 404, type);
    // Short enough that a publish reaches pages within B120's 60 seconds.
    const headers = { ...type, "cache-control": "public, max-age=30", etag: script.etag, vary: "accept-encoding" };
    if (c.req.header("if-none-match") === script.etag) return c.body(null, 304, headers);
    if (/\bgzip\b/.test(c.req.header("accept-encoding") ?? ""))
      return c.body(new Uint8Array(script.zipped), 200, { ...headers, "content-encoding": "gzip" });
    return c.body(script.body, 200, headers);
  });

  // B163, B167: loaded by sdk.js in place of the client while a tab holds a tagger session.
  app.get("/v1/tagger.js", (c) =>
    c.body(tagger, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=300" }),
  );

  // B325: a short link, sent on to its page. What an ad platform added to the address goes along, as the
  // click id is what credits the ad. A click that can't be counted still gets where it was going.
  app.get("/l/:code", async (c) => {
    const headers = { "cache-control": "no-store", "x-robots-tag": "noindex" };
    const code = c.req.param("code").toLowerCase();
    const [link] = /^[a-z0-9]{4,20}$/.test(code)
      ? await asSystem(db, (tx) =>
          tx
            .select({ id: shortLinks.id, ws: shortLinks.workspaceId, to: shortLinks.to, other: shortLinks.other })
            .from(shortLinks)
            .where(eq(shortLinks.code, code)),
        )
      : [];
    if (!link) return c.text("This link isn't in use any more.", 404, headers);
    // B335: one of two pages. The same person gets the same one by where and what they ask with, which is
    // worked out each time and kept nowhere, so there is nothing to ask their consent for.
    const who = `${clientIp((n) => c.req.header(n), peerOf(c), deps.ip) ?? randomBytes(8).toString("hex")}\n${c.req.header("user-agent") ?? ""}\n${c.req.header("accept-language") ?? ""}`;
    const arm = link.other && createHash("sha256").update(`${code}\n${who}`).digest()[0]! & 1 ? "b" : "a";
    const page = arm === "b" ? link.other! : link.to;
    const to = new URL(page);
    for (const [k, v] of new URL(c.req.url).searchParams) if (!to.searchParams.has(k)) to.searchParams.append(k, v);
    if (link.other) to.searchParams.set("ol_test", `${code}.${arm}`);
    if (c.req.method === "GET" && !(deps.dropBots && isbot(c.req.header("user-agent") ?? "bot"))) {
      const day = deps.now().toISOString().slice(0, 10);
      await inWorkspace(db, link.ws, (tx) =>
        tx
          .insert(shortLinkDays)
          .values({ workspaceId: link.ws, linkId: link.id, day, clicks: 1 })
          .onConflictDoUpdate({
            target: [shortLinkDays.linkId, shortLinkDays.day],
            set: { clicks: sql`${shortLinkDays.clicks} + 1` },
          }),
      ).catch((err) => console.error("a short link's click was not counted", err));
    }
    // With nothing to add, the address goes as it was written, as reading it can change its spelling.
    return c.body(null, 302, { ...headers, location: link.other || new URL(c.req.url).search ? to.href : page });
  });

  app.use("/v1/*", bodyLimit({ maxSize: MAX_BATCH_BYTES, onError: (c) => c.json({ error: "batch too large" }, 413) }));
  // Proxies in front (Vercel caches by cache-control) must not cache event posts.
  // Responses may set or carry identity, so nothing may keep them (B13).
  app.post("/v1/*", async (c, next) => {
    await next();
    c.header("cache-control", "private, no-store");
  });

  // B354: some vendors ask an address to prove itself before they send to it.
  app.get("/v1/hooks/:source", async (c) => {
    const id = c.req.param("source");
    const [source] = z.uuid().safeParse(id).success
      ? await asSystem(db, (tx) =>
          tx
            .select()
            .from(sources)
            .where(and(eq(sources.id, id), isNull(sources.removedAt))),
        )
      : [];
    const module = source?.type === "connector" ? connectors[source.module ?? ""] : undefined;
    if (!source || module?.kind !== "webhook" || !module.greet) return c.json({ error: "no such webhook" }, 404);
    const [conn] =
      deps.secretKey && source.connection
        ? await inWorkspace(db, source.workspaceId, (tx) =>
            tx
              .select()
              .from(connections)
              .where(
                and(
                  eq(connections.workspaceId, source.workspaceId),
                  eq(connections.name, source.connection!),
                  isNull(connections.deletedAt),
                ),
              ),
          )
        : [];
    const answer = module.greet(
      c.req.query() as Record<string, string>,
      module.settings.parse(source.settings),
      conn ? decryptSecrets(deps.secretKey!, conn.secrets) : {},
    );
    if (answer === undefined) return c.json({ error: "refused" }, 403);
    return c.body(answer, 200, {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    });
  });

  // A connector's webhook (D27). Only a request the vendor signed gets in (B180). Each request is
  // counted received or rejected, with the reason, for the source's health (B189).
  app.post(
    "/v1/hooks/:source",
    bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: "body too large" }, 413) }),
    async (c) => {
      const id = c.req.param("source");
      const [source] = z.uuid().safeParse(id).success
        ? await asSystem(db, (tx) =>
            tx
              .select()
              .from(sources)
              .where(and(eq(sources.id, id), isNull(sources.removedAt))),
          )
        : [];
      const module = source?.type === "connector" ? connectors[source.module ?? ""] : undefined;
      if (!source || module?.kind !== "webhook") return c.json({ error: "no such webhook" }, 404);
      // Vendors drop an address that fails for a while, so a paused one still answers (B345).
      if (source.pausedAt) return c.json({ ok: true });
      const now = deps.now();
      // Signatures cover the bytes as sent, so they are read before any decoding.
      const raw = Buffer.from(await c.req.arrayBuffer());
      const body = raw.toString("utf8");
      const tally = (rejected?: string) =>
        inWorkspace(db, source.workspaceId, (tx) => tallySource(tx, source, now, rejected, body));
      const [conn] =
        deps.secretKey && source.connection
          ? await inWorkspace(db, source.workspaceId, (tx) =>
              tx
                .select()
                .from(connections)
                .where(
                  and(
                    eq(connections.workspaceId, source.workspaceId),
                    eq(connections.name, source.connection!),
                    isNull(connections.deletedAt),
                  ),
                ),
            )
          : [];
      const hook = { header: (n: string) => c.req.header(n), headers: c.req.header(), raw, body };
      const settings = module.settings.parse(source.settings);
      const refused = module.verify(hook, settings, conn ? decryptSecrets(deps.secretKey!, conn.secrets) : {}, now);
      if (refused) {
        await tally(refused);
        return c.json({ error: refused }, 401);
      }
      const mapped = module.hook(hook, settings);
      if ("rejected" in mapped) {
        // Signed, so the vendor sending it again would not help.
        await tally(mapped.rejected);
        return c.json({ ok: false, rejected: mapped.rejected });
      }
      if ("ignored" in mapped) {
        await tally();
        return c.json({ ok: true, ignored: mapped.ignored });
      }
      const whole = await withCampaigns(
        db,
        source.workspaceId,
        await fromCodes(db, source.workspaceId, mapped.events, now),
        { secretKey: deps.secretKey, fetch: opts.fetch ?? fetch, now },
      );
      const events = whole.map((e) => connectorEvent(source, e, now));
      if (events.some((e) => !e)) {
        await tally("the connector made an event that is not valid");
        return c.json({ ok: false, rejected: "the connector made an event that is not valid" });
      }
      await enqueue(deps, c, source, events as Event[]);
      await tally();
      return c.json({ ok: true });
    },
  );

  // The page's consent answer (D5). Sets ol_consent on a change (B13), and ol_id while
  // identity is granted (B5), which it clears on a denial.
  app.post("/v1/consent", async (c) => {
    const parsed = consentSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "invalid consent", issues: parsed.error.issues }, 400);
    const source = await authenticate(deps, c.req.raw, parsed.data.writeKey);
    if (!source || source.type !== "browser") return c.json({ error: "unknown write key" }, 401);
    if (!source.origins.includes(c.req.header("origin") ?? "")) {
      await turnedAway(deps, source, c.req.header("origin"));
      return c.json({ error: "origin not allowed for this source" }, 403);
    }
    const { policy, version, families, clicks: kept } = await published(deps, source.workspaceId);
    const domain = domainOf(c, families);
    const now = deps.now().getTime();
    const purposes = granted(policy, parsed.data.purposes, gpcOn(c));
    const { id, consent, clear, others } = readCookies(c.req.header("cookie"), domain);
    for (const v of clear) c.header("set-cookie", v, { append: true });
    const same = consent?.p.join() === purposes.join();
    // The same answer keeps when it was given, wherever it is kept from now on.
    if (!same || consent!.d !== domain)
      c.header("set-cookie", consentCookie(same ? consent! : { p: purposes, t: now, cv: String(version) }, domain), {
        append: true,
      });

    const allowed = purposes.includes(policy.identity.purpose);
    // B330: they came from another of the business's domains, where they have an id already.
    const { fresh } = parsed.data;
    const from =
      allowed && !fresh && parsed.data.from && deps.secretKey
        ? openPass(deps.secretKey, source.workspaceId, parsed.data.from, now)
        : undefined;
    const known = fresh ? undefined : id && from ? withClicksOf(id, from) : (id ?? from);
    const sameAs =
      allowed && known ? [...new Set([...others, ...(from ? [from.a] : [])])].filter((a) => a !== known.a) : [];

    // D31: a known visitor's changed answer reaches their profile even if no event follows, as when a
    // denial clears ol_id. So does another id of theirs, at once, as a cookie saying so could be
    // written over by a page still leaving. The router applies it and sends it nowhere.
    const signals: Record<string, any> = gpcOn(c) ? withGpc(policy, parsed.data.signals) : (parsed.data.signals ?? {});
    if (
      (known && sameAs.length) ||
      (!same && id && (signals["answered"] === true || signals["optedOut"]?.length > 0))
    ) {
      const over = tooMany(deps, c, source, 1);
      if (over) return over;
      const eventId = uuidv7();
      const at = same ? { at: new Date(consent!.t).toISOString() } : {};
      await asSystem(db, (tx) =>
        tx.insert(ingestQueue).values({
          workspaceId: source.workspaceId,
          sourceId: source.id,
          eventId,
          receivedAt: deps.now(),
          body: {
            type: "consent",
            messageId: eventId,
            anonymousId: (known ?? id)!.a,
            timestamp: deps.now().toISOString(),
            context: { consent: { purposes, signals, ...at }, ...(sameAs.length && { sameAs }) },
          },
          ownOrigin: null,
        }),
      );
    }
    if (!allowed) {
      if (id) c.header("set-cookie", cookie("ol_id", "", 0, domain), { append: true });
      return c.json({ purposes, anonymousId: null, session: null });
    }
    // Minted here, never the page's ephemeral id (D5).
    const clicks = purposes.includes(policy.identity.clickIds.purpose);
    const seen = withClicks(
      touch(known ?? { a: uuidv7() }, now),
      fresh ? {} : (parsed.data.clickIds ?? {}),
      kept,
      clicks,
      now,
    );
    c.header("set-cookie", idCookie(seen, domain), { append: true });
    const pass =
      families.length > 1 && deps.secretKey ? { pass: passOf(deps.secretKey, source.workspaceId, seen, now) } : {};
    return c.json({ purposes, anonymousId: seen.a, session: sessionOf(seen) ?? null, ...pass });
  });

  // What browser parts did on the page (B30). The worker matches them to deliveries.
  app.post("/v1/receipts", async (c) => {
    const parsed = receiptsSchema.safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "invalid receipts", issues: parsed.error.issues }, 400);
    const source = await authenticate(deps, c.req.raw, parsed.data.writeKey);
    if (!source || source.type !== "browser") return c.json({ error: "unknown write key" }, 401);
    if (!source.origins.includes(c.req.header("origin") ?? ""))
      return c.json({ error: "origin not allowed for this source" }, 403);
    const over = tooMany(deps, c, source, parsed.data.receipts.length + (parsed.data.csp?.length ?? 0));
    if (over) return over;
    if (parsed.data.receipts.length) {
      const now = deps.now();
      await inWorkspace(db, source.workspaceId, (tx) =>
        tx.insert(receipts).values(
          parsed.data.receipts.map((r) => ({
            workspaceId: source.workspaceId,
            eventId: r.eventId,
            destination: r.destination,
            outcome: r.outcome,
            error: r.error ?? null,
            receivedAt: now,
          })),
        ),
      );
    }
    for (const r of parsed.data.csp ?? []) {
      const now = deps.now();
      await inWorkspace(db, source.workspaceId, (tx) =>
        tx
          .insert(cspReports)
          .values({ workspaceId: source.workspaceId, ...r, lastSeenAt: now })
          .onConflictDoUpdate({
            target: [cspReports.workspaceId, cspReports.destination, cspReports.host, cspReports.directive],
            set: { count: sql`${cspReports.count} + 1`, lastSeenAt: now },
          }),
      );
    }
    return c.json({ ok: true });
  });

  // B163, B167: test on URL and the tagger on the live site. The console's link carries a token,
  // swapped here once for a session secret. Every call is checked on this clock, against the
  // page's origin, and against the member's role now.
  type Tagger = typeof taggerSessions.$inferSelect;
  const EXPIRED = "This tagger link has expired or was already used. Open it again from Olanva.";
  async function refuse(c: Context, row: Tagger | undefined): Promise<Response | null> {
    if (!row || row.expiresAt.getTime() <= deps.now().getTime()) return c.json({ error: EXPIRED }, 401);
    if (c.req.header("origin") !== row.origin)
      return c.json({ error: "this tagger session belongs to another site" }, 403);
    const [source, member] = await asSystem(db, (tx) =>
      Promise.all([
        tx
          .select({ origins: sources.origins })
          .from(sources)
          .where(and(eq(sources.id, row.sourceId), isNull(sources.removedAt))),
        tx
          .select({ role: access.role })
          .from(access)
          .where(and(eq(access.workspaceId, row.workspaceId), eq(access.userId, row.userId))),
      ]),
    );
    if (!source[0]?.origins.includes(row.origin))
      return c.json({ error: "this site is no longer one of the workspace's addresses" }, 403);
    if (!member[0] || !(CAN.edit as readonly string[]).includes(member[0].role))
      return c.json({ error: "you can no longer edit this workspace" }, 403);
    return null;
  }

  app.post("/v1/tagger/session", async (c) => {
    const parsed = z.object({ token: z.string().min(1).max(100) }).safeParse(await readJson(c));
    if (!parsed.success) return c.json({ error: "invalid tagger token" }, 400);
    const tokenHash = hashSecret(parsed.data.token);
    const [row] = await asSystem(db, (tx) =>
      tx
        .select()
        .from(taggerSessions)
        .where(and(eq(taggerSessions.tokenHash, tokenHash), isNull(taggerSessions.secretHash))),
    );
    const refused = await refuse(c, row);
    if (refused) return refused;
    const secret = randomBytes(32).toString("base64url");
    // The secret column is set once, so a second use of the link finds nothing.
    const won = await asSystem(db, (tx) =>
      tx
        .update(taggerSessions)
        .set({ secretHash: hashSecret(secret) })
        .where(and(eq(taggerSessions.id, row!.id), isNull(taggerSessions.secretHash)))
        .returning({ id: taggerSessions.id }),
    );
    if (won.length === 0) return c.json({ error: EXPIRED }, 401);
    return c.json({ secret, mode: row!.mode, expiresAt: row!.expiresAt });
  });

  // The draft's rules and the planned event names. Nothing about destinations or connections.
  app.post("/v1/tagger/rules", async (c) => {
    const secret = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    const [row] = secret
      ? await asSystem(db, (tx) =>
          tx
            .select()
            .from(taggerSessions)
            .where(eq(taggerSessions.secretHash, hashSecret(secret))),
        )
      : [];
    const refused = await refuse(c, row);
    if (refused) return refused;
    const [draft] = await asSystem(db, (tx) =>
      tx.select({ body: drafts.body }).from(drafts).where(eq(drafts.workspaceId, row!.workspaceId)),
    );
    const config = draft ? configSchema.parse(draft.body) : (await published(deps, row!.workspaceId)).config;
    return c.json({
      mode: row!.mode,
      expiresAt: row!.expiresAt,
      rules: pageRules(config),
      events: Object.keys(config.plan)
        .filter((k) => k !== "*")
        .sort(),
      event: row!.event,
      console: `${row!.consoleUrl}/w/${row!.workspaceId}/tracking`,
    });
  });

  // /v1/b is the path analytics.js uses for batches.
  for (const path of ["/v1/batch", "/v1/b"]) {
    app.post(path, async (c) => {
      const batch = batchSchema.safeParse(await readJson(c));
      if (!batch.success) return c.json({ error: "invalid batch", issues: batch.error.issues }, 400);
      return accept(deps, c, batch.data.writeKey, batch.data.batch, batch.data.sentAt);
    });
  }

  // Segment's single event paths (B2).
  for (const [letter, type] of Object.entries(pathTypes)) {
    app.post(`/v1/${letter}`, async (c) => {
      const body = await readJson(c);
      if (typeof body !== "object" || body === null || Array.isArray(body))
        return c.json({ error: "invalid event", index: 0 }, 400);
      const event = { type, ...body } as Record<string, unknown>;
      return accept(deps, c, event["writeKey"], [event], event["sentAt"]);
    });
  }

  return app;
}

// B276: a site with the tag whose address isn't on the list, kept so its owner is told and not left
// wondering. The key is public and an Origin can be made up, so each is written at most once a
// minute, and a source keeps the first 20.
const TURNED = 20;
const told = new Map<string, number>();
async function turnedAway(deps: Deps, source: Source, origin: string | undefined): Promise<void> {
  const site = origin && origin.length <= 200 && /^https?:\/\//.test(origin) ? URL.parse(origin)?.origin : undefined;
  if (!site) return;
  const now = deps.now();
  const key = `${source.id} ${site}`;
  if (now.getTime() - (told.get(key) ?? -Infinity) < 60_000) return;
  if (told.size >= 1000) told.clear();
  told.set(key, now.getTime());
  await inWorkspace(deps.db, source.workspaceId, (tx) =>
    tx.execute(sql`insert into source_rejections (workspace_id, source_id, reason, count, last_seen_at)
      select ${source.workspaceId}, ${source.id}, ${`site ${site}`}, 1, ${now.toISOString()}::timestamptz
      where exists (select 1 from source_rejections where source_id = ${source.id} and reason = ${`site ${site}`}) or (select count(*) from source_rejections where source_id = ${source.id} and reason like 'site %') < ${TURNED}
      on conflict (source_id, reason) do update set count = source_rejections.count + 1, last_seen_at = excluded.last_seen_at`),
  );
}

// B189: one webhook request counted for the day, and why it was rejected when it was.
async function tallySource(tx: Tx, source: Source, at: Date, rejected: string | undefined, sample: string) {
  const day = at.toISOString().slice(0, 10);
  const ws = source.workspaceId;
  await tx
    .insert(sourceDays)
    .values({ workspaceId: ws, sourceId: source.id, day, received: 1, rejected: rejected ? 1 : 0 })
    .onConflictDoUpdate({
      target: [sourceDays.sourceId, sourceDays.day],
      set: { received: sql`${sourceDays.received} + 1`, rejected: sql`${sourceDays.rejected} + excluded.rejected` },
    });
  if (rejected) {
    // A request that failed its signature may come from anyone, so none of it is kept.
    const kept = rejected === "unsigned" || rejected === "bad signature" ? null : sample.slice(0, 2000);
    await tx
      .insert(sourceRejections)
      .values({ workspaceId: ws, sourceId: source.id, reason: rejected, count: 1, lastSeenAt: at, sample: kept })
      .onConflictDoUpdate({
        target: [sourceRejections.sourceId, sourceRejections.reason],
        set: { count: sql`${sourceRejections.count} + 1`, lastSeenAt: at, sample: kept },
      });
  } else {
    await tx
      .insert(sourceState)
      .values({ sourceId: source.id, workspaceId: ws, lastOkAt: at })
      .onConflictDoUpdate({ target: sourceState.sourceId, set: { lastOkAt: at } });
  }
}

// B344: two shops both have an order 101 and a customer 5. The second's carry its name.
function apartFrom<E extends Pick<SourceEvent, "properties" | "context">>(
  e: E,
  apart: string,
  own: readonly string[],
): E {
  const order = e.properties?.["order_id"];
  const ids = e.context?.["externalIds"] as { type: string; id: string }[] | undefined;
  return {
    ...e,
    ...(order !== undefined && { properties: { ...e.properties, order_id: `${apart}-${String(order)}` } }),
    ...(ids && {
      context: {
        ...e.context,
        externalIds: ids.map((x) => (own.includes(x.type) ? { ...x, id: `${apart}-${x.id}` } : x)),
      },
    }),
  };
}

// A connector's event on the wire. A key the site's own event also uses (shared) gives the same
// id as that event (B22). Otherwise the key is the source's own, so two sources never collide.
// Consent a record field gives rides as context.sourceConsent, dated when the field changed (B59).
function connectorEvent(
  source: Source,
  { dedupKey, shared, consent, record: _, code: _c, ad: _a, ...e }: SourceEvent,
  now: Date,
  account?: string,
): Event | undefined {
  const module = connectors[source.module ?? ""];
  if (source.apart) e = apartFrom(e, source.apart, module?.ownIds ?? []);
  const key = shared ? (source.apart ? `${source.apart}-${dedupKey}` : dedupKey) : `${source.id}:${dedupKey}`;
  const changes = consent?.map(({ since: _s, ...x }) => ({ ...x, at: x.at || e.timestamp || now.toISOString() }));
  // The app it came from, so ads see a CRM's events as the CRM's own (B186). Not Segment's
  // context.app, which any SDK may send.
  const connector = {
    name: source.module,
    title: module?.title,
    ...(module?.crm && { crm: true }),
    ...(account && { account }),
  };
  const event = {
    ...e,
    messageId: deriveEventId(source.workspaceId, e.event ?? e.type, key),
    context: { ...e.context, connector, ...(changes?.length && { sourceConsent: changes }) },
  };
  const parsed = connectorEventSchema.safeParse(event);
  return parsed.success && Buffer.byteLength(JSON.stringify(event)) <= MAX_EVENT_BYTES
    ? (parsed.data as Event)
    : undefined;
}

// For the worker's pull runner (D27): a pulled page's events queued as the collector queues any,
// with the page's own bookkeeping (cursor, counts) in the same transaction.
export function connectorQueue(db: Db, opts: { now?: () => Date } = {}) {
  const deps: Deps = {
    db,
    now: opts.now ?? (() => new Date()),
    ip: { trusted: PRIVATE_RANGES },
    configs: new Map(),
    sources: new Map(),
    reading: new Map(),
    cacheMs: 0,
    dropBots: false,
    writer: new Writer(db, 0),
  };
  // invalid: how many events the connector made that are not valid ones. fresh: how many weren't here before.
  return async (
    source: Source,
    events: SourceEvent[],
    also: (tx: Tx, invalid: number, fresh: number) => Promise<void>,
    account?: string,
  ): Promise<void> => {
    const made = (await fromCodes(db, source.workspaceId, events, deps.now())).map((e) =>
      connectorEvent(source, e, deps.now(), account),
    );
    const valid = made.filter((e): e is Event => e !== undefined);
    return enqueue(deps, undefined, source, valid, (tx, fresh) => also(tx, made.length - valid.length, fresh));
  };
}

// B202: the hidden form fields the workspace's CRM sources read the visitor's id from. A HubSpot
// form names its input by the property. A Salesforce form may name it otherwise (formField).
async function visitorFields(db: Db, workspaceId: string): Promise<string[]> {
  const rows = await inWorkspace(db, workspaceId, (tx) =>
    tx
      .select({ settings: sources.settings })
      .from(sources)
      .where(and(eq(sources.workspaceId, workspaceId), isNull(sources.removedAt), eq(sources.type, "connector"))),
  );
  const named = rows.map((r) => {
    const s = (r.settings ?? {}) as Record<string, unknown>;
    return s["visitorProperty"] ?? s["formField"] ?? s["visitorField"];
  });
  return [...new Set(named.filter((v): v is string => typeof v === "string" && v !== ""))];
}
