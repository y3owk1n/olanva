import type { BrowserDestination } from "@olanva/config";
import type { RoutedEvent } from "@olanva/plugin-kit";
import type { BrowserPart, PagePart } from "@olanva/plugin-kit/browser";
import { allows, granted, policy, type Policy } from "@olanva/consent";
import { cleanEvent, deriveEventId, uuidv7 } from "@olanva/ids";
import { watchCmp } from "./cmp.js";
import { startCodeless, told, type CodelessRule } from "./codeless.js";
import { onPage } from "./navigation.js";
import { arrived, carry } from "./sites.js";
import { fillVisitorFields } from "./visitor-field.js";

export const VERSION = "0.2.1"; // x-release-please-version

export type ClientOptions = {
  writeKey: string;
  // Needed only to derive event ids from a dedupKey (D8).
  workspaceId?: string;
  // The own-origin path the site forwards to the collector, such as "/_e", or a collect host (D4).
  endpoint: string;
  flushAt?: number;
  flushInterval?: number;
  // Destinations whose browser parts run on this page, from the collector (D16).
  destinations?: BrowserDestination[];
  currency?: string;
  // The published consent and identity items (D5, D11).
  consent?: Policy;
  // The published codeless rules (D24).
  rules?: CodelessRule[];
  // The sources whose scripts run here (D60).
  plugins?: { id: string; module: string; settings: unknown }[];
  // Hidden form fields to fill with the visitor's id (B202).
  formFields?: string[];
  // What ad platforms call the click id they add to a link (B10).
  clicks?: readonly string[];
  // Counts each page by itself (B328).
  pages?: boolean;
  // Every host of the business, by who can share a cookie, when there are several (B330).
  sites?: string[][];
};

type Condition = Exclude<BrowserDestination["events"][string], false>["when"] & {};

function holds(c: Condition, event: Props): boolean {
  let v: unknown = event;
  for (const k of c.path.split(".")) v = v !== null && typeof v === "object" ? (v as Props)[k] : undefined;
  const missing = v === undefined || v === null || v === "";
  return c.op === "equals"
    ? v === c.value
    : c.op === "in"
      ? (c.values as unknown[]).includes(v)
      : c.op === "exists"
        ? !missing
        : missing;
}
type CspReport = { destination: string; host: string; directive: string };

// A declared host matches itself, and *.x matches any subdomain of x.
const hostMatches = (declared: string, host: string) =>
  declared.startsWith("*.") ? host.endsWith(declared.slice(1)) : declared === host;
type Receipt = { eventId: string; destination: string; outcome: "fired" | "failed"; error?: string };

function parts(): Record<string, BrowserPart> {
  return (globalThis as { __ol_parts?: Record<string, BrowserPart> }).__ol_parts ?? {};
}

type Props = Record<string, unknown>;
export type TrackOptions = { dedupKey?: string };
declare global {
  // The tracking plan's events, filled in by the file `olanva types` writes (B62). Empty, any event goes.
  interface OlanvaTrackingPlan {}
}
type Plan = OlanvaTrackingPlan;
// track's arguments: once the plan is typed, a planned name and its properties.
export type TrackArgs<O> = keyof Plan extends never
  ? [event: string, properties?: Props, opts?: O]
  : {
      [E in keyof Plan]: {} extends Plan[E]
        ? [event: E, properties?: Plan[E], opts?: O]
        : [event: E, properties: Plan[E], opts?: O];
    }[keyof Plan];

type Queued = Props & { messageId: string; timestamp: string; beaconAt?: number };

const KEY_PREFIX = "ol_q:";
// The collector drops repeats for 24 hours (B7). A beaconed event older than
// this may have landed and is not sent again.
const BEACON_TRUST_MS = 23 * 60 * 60 * 1000;
const MAX_PER_REQUEST = 100;
const MAX_REQUEST_BYTES = 400 * 1024;
// sendBeacon queues at most 64 KB at a time.
const MAX_BEACON_BYTES = 60 * 1024;

// B399: how many letters the queue may take of the site's own storage, about a tenth of it.
const MAX_KEPT = 500_000;

const CAMPAIGN_KEY = "ol_campaign";
const LOOK = "ol_look";

// This tab's visit, for the landing campaign (B215).
function visit(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

// Each page keeps its own queue and adopts queues left by earlier pages.
// Two pages sending the same event is fine, the collector keeps one (B7).
function adopt(store: Storage | undefined): Queued[] {
  if (!store) return [];
  const out: Queued[] = [];
  for (const key of Object.keys(store)) {
    if (!key.startsWith(KEY_PREFIX)) continue;
    try {
      out.push(...(JSON.parse(store.getItem(key) ?? "[]") as Queued[]));
    } catch {
      // unreadable, dropped
    }
    store.removeItem(key);
  }
  const now = Date.now();
  return out
    .filter((e) => e.beaconAt === undefined || now - e.beaconAt < BEACON_TRUST_MS)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

export function createClient(opts: ClientOptions) {
  // What runs on this site (B343).
  const here = location.hostname.replace(/^www\./, "");
  opts = { ...opts, destinations: (opts.destinations ?? []).filter((d) => !d.sites || d.sites.includes(here)) };
  const opts_ = opts;
  // Before anything reads the address.
  let from = arrived(opts.sites);
  let pass: string | undefined;
  const flushAt = opts.flushAt ?? 10;
  const interval = opts.flushInterval ?? 2000;
  const url = `${opts.endpoint.replace(/\/$/, "")}/v1/batch`;
  const receiptUrl = `${opts.endpoint.replace(/\/$/, "")}/v1/receipts`;
  const consentUrl = `${opts.endpoint.replace(/\/$/, "")}/v1/consent`;
  const rules = opts.consent ?? policy();
  const receipts: Receipt[] = [];
  const csp: CspReport[] = [];
  const cspSeen = new Set<string>();
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;
  const store = storage();
  const key = KEY_PREFIX + uuidv7();
  // Page scoped, and marked so, until the collector returns the identity cookie's id (B5).
  const pageId = uuidv7();
  // Click ids on the landing URL, sent with each consent answer (B10). The configured
  // param stands in for gclid, which Safari strips.
  const clickIds: Record<string, string> = {};
  const query = new URLSearchParams(location.search);
  for (const k of opts.clicks ?? []) {
    const v = query.get(k);
    if (v) clickIds[k] = v;
  }
  const fallback = rules.identity.clickIds.param && query.get(rules.identity.clickIds.param);
  if (fallback && !clickIds["gclid"]) clickIds["gclid"] = fallback;
  let who = { anonymousId: pageId, ephemeral: true };
  // The collector's reply to the page's consent answer. Until then events wait in memory only (D5).
  let answer: { purposes: string[]; signals: Props } | undefined;
  let held: Queued[] = [];
  let deciding: Promise<void> = Promise.resolve();
  let userId: string | undefined;
  // The page's last answer on consent, and whether the next is for someone new (B358).
  let chosen: [purposes: string[], signals: Props] | undefined;
  let fresh = false;
  let queue = adopt(store);
  let inflight = false;
  // A batch and a consent answer are never in flight together, so a batch response
  // carrying the older cookie cannot land after the answer and undo it (D5).
  let answering = false;
  let sending: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 0;

  const save = () => {
    // The newest, as an ad blocker can keep the collector away from someone for good.
    const kept: string[] = [];
    let room = MAX_KEPT;
    for (let i = queue.length - 1; i >= 0; i--) {
      const e = JSON.stringify(queue[i]);
      if ((room -= e.length + 1) < 0) break;
      kept.unshift(e);
    }
    try {
      if (kept.length) store?.setItem(key, `[${kept.join()}]`);
      else store?.removeItem(key);
    } catch {
      // storage full or blocked, the memory queue still sends
    }
  };

  const body = (batch: Queued[]) =>
    JSON.stringify({
      writeKey: opts.writeKey,
      sentAt: new Date().toISOString(),
      batch: batch.map(({ beaconAt: _, ...e }) => e),
    });

  const schedule = (delay: number) => {
    if (timer === undefined) timer = setTimeout(() => ((timer = undefined), void flush()), delay);
  };

  // In bytes, as the collector counts. A letter outside English takes up to four.
  const bytesOf = (e: Queued) => new TextEncoder().encode(JSON.stringify(e)).length;
  // Up to MAX_PER_REQUEST events and under maxBytes (the collector takes 500 KB).
  const nextBatch = (from: Queued[], maxBytes = MAX_REQUEST_BYTES) => {
    const out: Queued[] = [];
    let bytes = 0;
    for (const e of from.slice(0, MAX_PER_REQUEST)) {
      bytes += bytesOf(e);
      if (out.length > 0 && bytes > maxBytes) break;
      out.push(e);
    }
    return out;
  };

  // force: sends while an answer waits, for the events tracked before it. Says whether a batch went.
  async function flush(force = false): Promise<boolean> {
    if (inflight || (answering && !force) || queue.length === 0) return false;
    inflight = true;
    const batch = nextBatch(queue);
    let drop: Queued[] = [];
    try {
      // With cookies on a collect host too, so ol_id comes back (B229).
      const req = fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "text/plain" },
        body: body(batch),
      });
      sending = req.catch(() => undefined);
      const res = await req;
      if (res.ok) {
        drop = batch;
        const told = (await res.json().catch(() => ({}))) as { purposes?: string[] };
        if (told.purposes && !answering) narrow(told.purposes);
      } else if (res.status === 400) {
        // One bad event rejects the batch. Drop it alone and send the rest (B15).
        const err = (await res.json().catch(() => ({}))) as { index?: unknown };
        drop = typeof err.index === "number" && batch[err.index] ? [batch[err.index]!] : batch;
      } else if (res.status < 500 && res.status !== 408 && res.status !== 429) drop = batch;
    } catch {
      // offline or unreachable, retried below
    }
    inflight = false;
    if (drop.length === 0) {
      backoff = Math.min(Math.max(1000, backoff * 2), 60_000);
      schedule(backoff);
      return false;
    }
    backoff = 0;
    const gone = new Set(drop.map((e) => e.messageId));
    queue = queue.filter((e) => !gone.has(e.messageId));
    save();
    if (queue.length && !force) void flush();
    return true;
  }

  // Receipts tell the console a browser part fired or failed (B30). Best effort.
  const sendReceipts = (useBeacon: boolean) => {
    clearTimeout(receiptTimer);
    receiptTimer = undefined;
    if (receipts.length === 0 && csp.length === 0) return;
    const body = JSON.stringify({
      writeKey: opts.writeKey,
      receipts: receipts.splice(0, 500),
      ...(csp.length && { csp: csp.splice(0, 50) }),
    });
    if (useBeacon && typeof navigator.sendBeacon === "function")
      navigator.sendBeacon(receiptUrl, new Blob([body], { type: "text/plain" }));
    else
      void fetch(receiptUrl, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "text/plain" },
        body,
        keepalive: true,
      }).catch(() => undefined);
    if (receipts.length) sendReceipts(useBeacon);
  };
  const receipt = (r: Receipt) => {
    receipts.push(r);
    receiptTimer ??= setTimeout(() => sendReceipts(false), 1000);
  };

  // B133: the site's Content Security Policy blocked a host a destination's part uses.
  if (typeof document !== "undefined") {
    document.addEventListener("securitypolicyviolation", (e) => {
      let host: string;
      try {
        host = new URL(e.blockedURI).host;
      } catch {
        return;
      }
      // script-src-elem and the like are reported as their base directive, the one a site sets.
      const directive = (e.effectiveDirective || e.violatedDirective).split(" ")[0]!.replace(/-(elem|attr)$/, "");
      for (const d of opts.destinations ?? []) {
        const k = `${d.name} ${host} ${directive}`;
        if (cspSeen.has(k) || !d.hosts?.some((h) => hostMatches(h, host))) continue;
        cspSeen.add(k);
        csp.push({ destination: d.name, host, directive });
        receiptTimer ??= setTimeout(() => sendReceipts(false), 1000);
      }
    });
  }

  // Each destination that runs on the page gets the event once it leaves, when the
  // event's consent has all its purposes, as the router decides for the server path (B51).
  // A part loads once, before the first event its destination may have (B51).
  const loaded = new Map<string, Promise<void>>();
  const ready = (d: BrowserDestination, purposes: readonly string[]): Promise<void> => {
    let p = loaded.get(d.name);
    if (!p) {
      const part = parts()[d.module];
      p = part
        ? Promise.resolve(part.load?.(d.settings, purposes))
        : Promise.reject(new Error(`no browser part for ${d.module}`));
      loaded.set(d.name, p);
    }
    return p;
  };
  const runParts = (event: Queued) => {
    const key = String(event["type"] === "track" ? event["event"] : event["type"]);
    const quiet = (event["context"] as Props | undefined)?.["quiet"] === true;
    const purposes = ((event["context"] as Props | undefined)?.["consent"] as { purposes?: string[] } | undefined)
      ?.purposes ?? ["necessary"];
    for (const d of opts.destinations ?? []) {
      const rule = d.events[key] ?? d.events["*"] ?? (d.all ? {} : undefined);
      if (!rule || (quiet && !d.events[key]) || !allows(purposes, d.purposes)) continue;
      const copy: Props = rule.as && event["type"] === "track" ? { ...event, event: rule.as } : { ...event };
      // What the site charges in, for an amount with no currency (D39). The event itself stays as it came.
      const props = (copy["properties"] ?? {}) as Props;
      if (opts.currency && !props["currency"] && ["value", "revenue", "total", "price"].some((k) => props[k] != null))
        copy["properties"] = { ...props, currency: opts.currency };
      if (rule.when && !holds(rule.when, copy)) continue;
      ready(d, purposes)
        .then(() => parts()[d.module]!.send(copy as unknown as RoutedEvent, d.settings))
        .then(
          () => receipt({ eventId: event.messageId, destination: d.name, outcome: "fired" }),
          (err: unknown) =>
            receipt({
              eventId: event.messageId,
              destination: d.name,
              outcome: "failed",
              error: String(err instanceof Error ? err.message : err).slice(0, 500),
            }),
        );
    }
  };

  // Sends what fits by beacon. Returns how many events went.
  const beaconAll = (list: Queued[]) => {
    let sent = 0;
    while (sent < list.length) {
      const chunk = nextBatch(list.slice(sent), MAX_BEACON_BYTES);
      if (!navigator.sendBeacon(url, new Blob([body(chunk)], { type: "text/plain" }))) break;
      sent += chunk.length;
    }
    return sent;
  };

  // Events still queued when the page goes away leave by beacon (B9). Those still waiting
  // for the CMP go as pending, which the router treats as necessary only (B52).
  const beacon = () => {
    sendReceipts(true);
    if (typeof navigator.sendBeacon !== "function") return;
    if (held.length) {
      const pending = held.map((e) =>
        stamp(e, { purposes: ["necessary"], signals: {}, pending: true }, { anonymousId: pageId, ephemeral: true }),
      );
      held = held.slice(beaconAll(pending));
    }
    if (queue.length === 0) return;
    const now = Date.now();
    for (const e of queue.slice(0, beaconAll(queue))) e.beaconAt = now;
    save();
  };
  addEventListener("online", () => {
    backoff = 0;
    clearTimeout(timer);
    timer = undefined;
    void flush();
  });
  if (queue.length) schedule(0);

  // B215: the page's utm_ parameters, as analytics.js sends them. A page without them carries
  // the visit's landing campaign, kept for the tab once the visitor's id is granted.
  const campaign = () => {
    const c: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(location.search))
      if (v && /^utm_(campaign|source|medium|term|content)$/.test(k)) c[k === "utm_campaign" ? "name" : k.slice(4)] = v;
    if (Object.keys(c).length) return { campaign: c };
    const kept = visit()?.getItem(CAMPAIGN_KEY);
    return kept ? { campaign: JSON.parse(kept) as Record<string, string> } : {};
  };
  let landing = campaign().campaign;
  const context = () => ({
    library: { name: "@olanva/browser", version: VERSION },
    ...campaign(),
    page: {
      path: location.pathname,
      referrer: document.referrer,
      search: location.search,
      title: document.title,
      url: location.href,
    },
    userAgent: navigator.userAgent,
    locale: navigator.language,
  });

  function eventId(name: string, opts?: { dedupKey?: string | undefined }): string {
    if (opts?.dedupKey === undefined) return uuidv7();
    if (!opts_.workspaceId) throw new Error("olanva: a dedupKey needs the workspaceId option");
    return deriveEventId(opts_.workspaceId, name, opts.dedupKey);
  }

  // The id and consent an event leaves with.
  function stamp(e: Queued, consent: Props, id: { anonymousId: string; ephemeral: boolean }): Queued {
    const ctx: Props = { ...(e["context"] as Props), consent };
    if (id.ephemeral) ctx["ephemeral"] = true;
    return { ...e, anonymousId: id.anonymousId, context: ctx };
  }

  function release(e: Queued) {
    const event = stamp(e, answer!, who);
    queue.push(event);
    save();
    runParts(event);
    if (queue.length >= flushAt) void flush();
    else schedule(interval);
  }

  // One plugin that fails leaves the page and the rest as they were (B340).
  const attempt = (run: () => void) => {
    try {
      run();
    } catch (err) {
      console.error("olanva: a plugin failed", err);
    }
  };
  // The page sources that hear each event (D60).
  const hearing: ((e: { event: string; id: string; properties: Props }) => void)[] = [];

  function enqueue(fields: Props, timestamp = new Date().toISOString(), messageId = uuidv7()): string {
    const event: Queued = cleanEvent({
      ...fields,
      messageId,
      ...(userId === undefined ? {} : { userId }),
      timestamp,
      context: { ...context(), ...(fields["context"] as Props | undefined) },
    });
    // An event tracked while an answer is on its way leaves under that answer.
    if (answer && !answering) release(event);
    else held.push(event);
    if (event["type"] === "track")
      for (const hear of hearing) {
        attempt(() =>
          hear({
            event: String(event["event"]),
            id: event.messageId,
            properties: (event["properties"] ?? {}) as Props,
          }),
        );
      }
    return event.messageId;
  }

  // The page's consent answer. The collector applies GPC, sets the cookies and returns the
  // id to use (D5). Unreachable, the page uses its own reading and stays ephemeral.
  const visitorId = () =>
    !who.ephemeral && answer?.purposes.includes(rules.identity.purpose) ? who.anonymousId : undefined;
  // The scripts told of each answer about who the visitor is (B373).
  const meeting: ((id: string | undefined) => void)[] = [];
  let last = "";
  function decide(purposes: string[], signals: Props = {}): Promise<void> {
    if ((navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true)
      signals = { ...signals, gpc: true };
    // A CMP may report the same state twice (an event and a first read).
    const key = JSON.stringify([purposes, signals]);
    if (key === last && !fresh) return deciding;
    last = key;
    chosen = [purposes, signals];
    deciding = deciding.then(async () => {
      answering = true;
      await sending;
      // Events tracked before this answer leave first, under the cookie they were tracked with (B55).
      while (await flush(true));
      let reply: { purposes: string[]; anonymousId: string | null; pass?: string } = {
        purposes: granted(
          rules,
          purposes,
          (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true,
        ),
        anonymousId: null,
      };
      try {
        const res = await fetch(consentUrl, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "text/plain" },
          body: JSON.stringify({
            writeKey: opts.writeKey,
            purposes,
            signals,
            clickIds,
            ...(from && { from }),
            ...(fresh && { fresh }),
          }),
        });
        if (res.ok) {
          reply = (await res.json()) as typeof reply;
          fresh = false;
        }
      } catch {
        // offline, the page's own reading stands
      }
      answering = false;
      pass = reply.pass;
      if (reply.anonymousId) from = undefined;
      take(reply.purposes, signals, reply.anonymousId);
      letGo();
    });
    return deciding;
  }
  function take(purposes: string[], signals: Props, anonymousId: string | null) {
    const less = answer?.purposes.some((p) => !purposes.includes(p));
    answer = { purposes, signals };
    // The site's other tabs are told to look, and nothing of it is kept.
    if (less)
      try {
        store?.setItem(LOOK, "1");
        store?.removeItem(LOOK);
      } catch {
        // storage full or blocked, they hear it with their next batch
      }
    // Loaded vendor tags hear each answer, so their own automatic events stop on a withdrawal (B55).
    for (const d of opts.destinations ?? [])
      if (loaded.has(d.name)) parts()[d.module]?.consent?.(allows(purposes, d.purposes), d.settings, purposes);
      // B368. One that fails says so on its first event.
      else if (d.early && allows(purposes, d.purposes)) ready(d, purposes).catch(() => undefined);
    who = anonymousId ? { anonymousId, ephemeral: false } : { anonymousId: pageId, ephemeral: true };
    try {
      if (who.ephemeral) visit()?.removeItem(CAMPAIGN_KEY);
      else if (landing) visit()?.setItem(CAMPAIGN_KEY, JSON.stringify(landing));
    } catch {
      // storage full or blocked, later pages carry only their own campaign
    }
    for (const meet of meeting) attempt(() => meet(visitorId()));
  }
  function letGo() {
    const waiting = held;
    held = [];
    for (const e of waiting) release(e);
    if (queue.length) schedule(0);
  }
  // B55: withdrawn on another page since. Never widened, as only an answer given here does that.
  function narrow(now: string[]) {
    const left = answer?.purposes.filter((p) => now.includes(p));
    if (!left || left.length === answer!.purposes.length) return;
    chosen = [left, answer!.signals];
    // Asked again, the person's yes counts, though this page has heard the same before.
    if (rules.adapter.adapter === "api") last = "";
    take(left, answer!.signals, left.includes(rules.identity.purpose) && !who.ephemeral ? who.anonymousId : null);
  }
  // What happens from here on waits until the latest answer is known.
  const look = () => {
    if (!answer) return;
    answering = true;
    deciding = deciding.then(async () => {
      answering = true;
      let now: string[] | undefined;
      try {
        const res = await fetch(consentUrl, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "text/plain" },
          body: JSON.stringify({ writeKey: opts.writeKey }),
        });
        if (res.ok) now = ((await res.json()) as { purposes?: string[] }).purposes;
      } catch {
        // offline, what the page knew stands
      }
      answering = false;
      if (now) narrow(now);
      letGo();
    });
  };
  addEventListener("storage", (e) => e.key === LOOK && e.newValue && look());
  // Brought back by the back button as it was left, with nothing loaded again.
  addEventListener("pageshow", (e) => e.persisted && look());
  // With no banner the page's own grant is the answer, and says so for the checklist (B170).
  if (rules.adapter.adapter === "none") void decide(rules.adapter.granted, { cmp: "none" });
  else if (rules.adapter.adapter !== "api") watchCmp(rules, (purposes, signals) => void decide(purposes, signals));

  const known = () => answer?.purposes.includes(rules.identity.purpose) ?? false;
  startCodeless(opts.rules ?? [], {
    // The rule id lets health count how often each rule fires (B164).
    track: (rule, event, properties) => void enqueue({ type: "track", event, properties, context: { rule } }),
    identify: (traits) => void enqueue({ type: "identify", traits }),
    identityGranted: known,
  });
  // With no 0, O, 1, I or L, which look alike when typed over.
  const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  let code: string | undefined;
  const pageCode = () =>
    (code ??= [...crypto.getRandomValues(new Uint8Array(5))].map((n) => LETTERS[n % LETTERS.length]).join(""));
  // B340: each on its own, so one that fails leaves the page and the rest as they were.
  const offered = new Map<string, unknown>();
  for (const p of opts.plugins ?? []) {
    const context = { via: p.id };
    try {
      const own = (parts()[p.module] as unknown as PagePart | undefined)?.start(
        {
          track: (event, properties = {}, o) =>
            void enqueue(
              { type: "track", event, properties, context: { ...context, ...(o?.quiet && { quiet: true }) } },
              undefined,
              eventId(event, o),
            ),
          onEvent: (hear) => void hearing.push(hear),
          onVisitor: (meet) => void meeting.push(meet),
          identify: (who) => {
            const traits = known() ? told(who) : {};
            if (Object.keys(traits).length) enqueue({ type: "identify", traits, context });
          },
          code: pageCode,
          ...(rules.adapter.adapter === "api" && {
            consent: {
              purposes: rules.purposes,
              refused:
                (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true ? rules.gpc.deny : [],
              answer: (purposes: string[]) => decide(purposes, { cmp: "olanva", answered: true }),
            },
          }),
        },
        p.settings,
      );
      // By its name as its maker says it, or in full where two share one (B359).
      for (const n of [p.module, p.module.split(":").at(-1)!])
        if (own !== undefined && !offered.has(n)) offered.set(n, own);
    } catch (err) {
      console.error(`olanva: ${p.module} could not start`, err);
    }
  }
  fillVisitorFields(opts.formFields ?? [], visitorId);

  const page = (name?: unknown, properties?: Props): Props => ({
    type: "page",
    ...(name === undefined ? {} : { name }),
    properties: { ...context().page, ...properties },
  });
  // B328: whether the site has counted the page it is on itself, which stands in for ours.
  let counted = false;
  // What it said of that page.
  let own: [name?: unknown, properties?: Props | undefined] = [];

  // Each call returns the event id, to pass to a backend as x-ol-event-id (D8).
  const client = {
    // Pass the same dedupKey (an order id, say) on the server to share the id (D8).
    track: (...[event, properties = {}, opts]: TrackArgs<TrackOptions>) =>
      enqueue({ type: "track", event, properties }, undefined, eventId(event, opts)),
    page: (name?: string, properties: Props = {}) => {
      counted = true;
      own = [name, properties];
      return enqueue(page(name, properties));
    },
    identify: (id?: string, traits: Props = {}) => {
      if (id !== undefined) userId = id;
      return enqueue({ type: "identify", traits });
    },
    group: (groupId: string, traits: Props = {}) => enqueue({ type: "group", groupId, traits }),
    // For the api adapter: the site's own banner gives the purposes granted.
    consent: (purposes: string[]) =>
      rules.adapter.adapter === "api" ? decide(purposes, { cmp: "api", answered: true }) : Promise.resolve(),
    // The id this visitor is known by, for a server or a form of the site's own. None until they allow one.
    visitorId: (): string | undefined => visitorId(),
    // B358: the person signed out. What was tracked before leaves as theirs, and what comes after is
    // someone new's, who came by no ad.
    reset: (): Promise<void> => {
      userId = undefined;
      code = undefined;
      landing = undefined;
      try {
        visit()?.removeItem(CAMPAIGN_KEY);
      } catch {
        // storage this browser refuses
      }
      fresh = true;
      if (!chosen) return Promise.resolve();
      // Held from here on, until the new id is back.
      answering = true;
      return decide(...chosen);
    },
    alias: (to: string, previousId?: string) => {
      const from = previousId ?? userId ?? who.anonymousId;
      userId = to;
      return enqueue({ type: "alias", previousId: from });
    },
    // B356: what a connected plugin offers the site's own code. use is never called for one that isn't connected.
    plugin: (name: string, use: (own: any) => void): void => {
      if (offered.has(name)) use(offered.get(name));
    },
    flush,
    // For calls a page made before the script loaded, with their own time.
    replay: (timestamp: string, method: string, args: unknown[]) => {
      if (method === "consent" && Array.isArray(args[0])) {
        if (rules.adapter.adapter === "api") void decide(args[0] as string[], { cmp: "api", answered: true });
        return;
      }
      if (method === "reset") return void client.reset();
      if (method === "plugin") {
        try {
          if (typeof args[1] === "function") client.plugin(String(args[0]), args[1] as (own: any) => void);
        } catch (err) {
          console.error("olanva: the site's own code for a plugin failed", err);
        }
        return;
      }
      if (method === "identify" && typeof args[0] === "string") userId = args[0];
      const fields: Record<string, (a: unknown[]) => Props> = {
        track: (a) => ({ type: "track", event: a[0], properties: a[1] ?? {} }),
        page: (a) => page(a[0], a[1] as Props | undefined),
        identify: (a) => ({ type: "identify", traits: a[1] ?? {} }),
        group: (a) => ({ type: "group", groupId: a[0], traits: a[1] ?? {} }),
      };
      if (method === "page") {
        counted = true;
        own = [args[0], args[1] as Props | undefined];
      }
      const f = fields[method];
      if (f)
        enqueue(
          f(args),
          timestamp,
          method === "track" ? eventId(String(args[0]), args[2] as TrackOptions | undefined) : uuidv7(),
        );
    },
  };
  carry(opts.sites, () => pass);
  // A page is its path, or its #/path in an app that routes by one. What follows a ? sorts and filters.
  if (opts.pages)
    onPage(
      (u) => u.pathname + (u.hash.startsWith("#/") ? u.hash : ""),
      () => {
        const at = new Date().toISOString();
        counted = false;
        own = [];
        return () => counted || void enqueue(page(), at);
      },
      () => void enqueue(page(...own)),
    );
  // Last, as a page left early is counted by listeners above and Chrome calls them in this order.
  addEventListener("pagehide", beacon);
  return client;
}

export type Client = ReturnType<typeof createClient>;
