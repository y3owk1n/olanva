import { deriveEventId, uuidv7 } from "@fluxwren/ids";

export const VERSION = "0.0.0";

export type ClientOptions = {
  writeKey: string;
  // Needed only to derive event ids from a dedupKey (D8).
  workspaceId?: string;
  // The own-origin path the site forwards to the collector, such as "/_e" (D4).
  endpoint: string;
  flushAt?: number;
  flushInterval?: number;
  // Destinations whose browser parts run on this page, from the collector (D16).
  destinations?: BrowserDestination[];
};

// As @fluxwren/config's browserPlan gives it.
export type BrowserDestination = { name: string; module: string; settings: unknown; purposes: string[]; all: boolean; events: Record<string, { as?: string }> };
type Part = { send(event: Props, settings: unknown): Promise<void> };
type Receipt = { eventId: string; destination: string; outcome: "fired" | "failed"; error?: string };

function parts(): Record<string, Part> {
  return (globalThis as { __fw_parts?: Record<string, Part> }).__fw_parts ?? {};
}

type Props = Record<string, unknown>;
export type TrackOptions = { dedupKey?: string };
type Queued = Props & { messageId: string; timestamp: string; beaconAt?: number };

const KEY_PREFIX = "fw_q:";
// The collector drops repeats for 24 hours (B7). A beaconed event older than
// this may have landed and is not sent again.
const BEACON_TRUST_MS = 23 * 60 * 60 * 1000;
const MAX_PER_REQUEST = 100;
const MAX_REQUEST_BYTES = 400 * 1024;
// sendBeacon queues at most 64 KB at a time.
const MAX_BEACON_BYTES = 60 * 1024;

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
  const opts_ = opts;
  const flushAt = opts.flushAt ?? 10;
  const interval = opts.flushInterval ?? 2000;
  const url = `${opts.endpoint.replace(/\/$/, "")}/v1/batch`;
  const receiptUrl = `${opts.endpoint.replace(/\/$/, "")}/v1/receipts`;
  const receipts: Receipt[] = [];
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;
  const store = storage();
  const key = KEY_PREFIX + uuidv7();
  // Page scoped until the identity cookie arrives (step 4).
  const anonymousId = uuidv7();
  let userId: string | undefined;
  let queue = adopt(store);
  let inflight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 0;

  const save = () => {
    try {
      if (queue.length) store?.setItem(key, JSON.stringify(queue));
      else store?.removeItem(key);
    } catch {
      // storage full or blocked, the memory queue still sends
    }
  };

  const body = (batch: Queued[]) =>
    JSON.stringify({ writeKey: opts.writeKey, sentAt: new Date().toISOString(), batch: batch.map(({ beaconAt: _, ...e }) => e) });

  const schedule = (delay: number) => {
    if (timer === undefined) timer = setTimeout(() => ((timer = undefined), void flush()), delay);
  };

  // Up to MAX_PER_REQUEST events and under maxBytes (the collector takes 500 KB).
  const nextBatch = (from: Queued[], maxBytes = MAX_REQUEST_BYTES) => {
    const out: Queued[] = [];
    let bytes = 0;
    for (const e of from.slice(0, MAX_PER_REQUEST)) {
      bytes += JSON.stringify(e).length;
      if (out.length > 0 && bytes > maxBytes) break;
      out.push(e);
    }
    return out;
  };

  async function flush(): Promise<void> {
    if (inflight || queue.length === 0) return;
    inflight = true;
    const batch = nextBatch(queue);
    let drop: Queued[] = [];
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "text/plain" }, body: body(batch) });
      if (res.ok) drop = batch;
      else if (res.status === 400) {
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
      return;
    }
    backoff = 0;
    const gone = new Set(drop.map((e) => e.messageId));
    queue = queue.filter((e) => !gone.has(e.messageId));
    save();
    if (queue.length) void flush();
  }

  // Receipts tell the console a browser part fired or failed (B30). Best effort.
  const sendReceipts = (useBeacon: boolean) => {
    clearTimeout(receiptTimer);
    receiptTimer = undefined;
    if (receipts.length === 0) return;
    const body = JSON.stringify({ writeKey: opts.writeKey, receipts: receipts.splice(0, 500) });
    if (useBeacon && typeof navigator.sendBeacon === "function") navigator.sendBeacon(receiptUrl, new Blob([body], { type: "text/plain" }));
    else void fetch(receiptUrl, { method: "POST", headers: { "content-type": "text/plain" }, body, keepalive: true }).catch(() => undefined);
    if (receipts.length) sendReceipts(useBeacon);
  };
  const receipt = (r: Receipt) => {
    receipts.push(r);
    receiptTimer ??= setTimeout(() => sendReceipts(false), 1000);
  };

  // Each destination that runs on the page gets the event as it is queued.
  // Purposes other than necessary wait for consent, which arrives in step 4 (the router skips them too).
  const runParts = (event: Queued) => {
    const key = String(event["type"] === "track" ? event["event"] : event["type"]);
    for (const d of opts.destinations ?? []) {
      const rule = d.events[key] ?? d.events["*"] ?? (d.all ? {} : undefined);
      if (!rule || d.purposes.some((p) => p !== "necessary")) continue;
      const part = parts()[d.module];
      const copy = rule.as && event["type"] === "track" ? { ...event, event: rule.as } : { ...event };
      Promise.resolve()
        .then(() => (part ? part.send(copy, d.settings) : Promise.reject(new Error(`no browser part for ${d.module}`))))
        .then(
          () => receipt({ eventId: event.messageId, destination: d.name, outcome: "fired" }),
          (err: unknown) => receipt({ eventId: event.messageId, destination: d.name, outcome: "failed", error: String(err instanceof Error ? err.message : err).slice(0, 500) }),
        );
    }
  };

  // Events still queued when the page goes away leave by beacon (B9).
  const beacon = () => {
    sendReceipts(true);
    if (queue.length === 0 || typeof navigator.sendBeacon !== "function") return;
    const now = Date.now();
    let rest = queue;
    while (rest.length) {
      const chunk = nextBatch(rest, MAX_BEACON_BYTES);
      if (!navigator.sendBeacon(url, new Blob([body(chunk)], { type: "text/plain" }))) break;
      for (const e of chunk) e.beaconAt = now;
      rest = rest.slice(chunk.length);
    }
    save();
  };
  addEventListener("pagehide", beacon);
  addEventListener("online", () => {
    backoff = 0;
    clearTimeout(timer);
    timer = undefined;
    void flush();
  });
  if (queue.length) schedule(0);

  const context = () => ({
    library: { name: "@fluxwren/browser", version: VERSION },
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

  function eventId(name: string, opts?: TrackOptions): string {
    if (opts?.dedupKey === undefined) return uuidv7();
    if (!opts_.workspaceId) throw new Error("fluxwren: a dedupKey needs the workspaceId option");
    return deriveEventId(opts_.workspaceId, name, opts.dedupKey);
  }

  function enqueue(fields: Props, timestamp = new Date().toISOString(), messageId = uuidv7()): string {
    const event: Queued = {
      ...fields,
      messageId,
      anonymousId,
      ...(userId === undefined ? {} : { userId }),
      timestamp,
      context: context(),
    };
    queue.push(event);
    save();
    runParts(event);
    if (queue.length >= flushAt) void flush();
    else schedule(interval);
    return event.messageId;
  }

  // Each call returns the event id, to pass to a backend as x-fw-event-id (D8).
  return {
    // Pass the same dedupKey (an order id, say) on the server to share the id (D8).
    track: (event: string, properties: Props = {}, opts?: TrackOptions) =>
      enqueue({ type: "track", event, properties }, undefined, eventId(event, opts)),
    page: (name?: string, properties: Props = {}) =>
      enqueue({ type: "page", ...(name === undefined ? {} : { name }), properties: { ...context().page, ...properties } }),
    identify: (id?: string, traits: Props = {}) => {
      if (id !== undefined) userId = id;
      return enqueue({ type: "identify", traits });
    },
    group: (groupId: string, traits: Props = {}) => enqueue({ type: "group", groupId, traits }),
    alias: (to: string, previousId?: string) => {
      const from = previousId ?? userId ?? anonymousId;
      userId = to;
      return enqueue({ type: "alias", previousId: from });
    },
    flush,
    // For calls a page made before the script loaded, with their own time.
    replay: (timestamp: string, method: string, args: unknown[]) => {
      if (method === "identify" && typeof args[0] === "string") userId = args[0];
      const fields: Record<string, (a: unknown[]) => Props> = {
        track: (a) => ({ type: "track", event: a[0], properties: a[1] ?? {} }),
        page: (a) => ({ type: "page", ...(a[0] === undefined ? {} : { name: a[0] }), properties: { ...context().page, ...((a[1] as Props) ?? {}) } }),
        identify: (a) => ({ type: "identify", traits: a[1] ?? {} }),
        group: (a) => ({ type: "group", groupId: a[0], traits: a[1] ?? {} }),
      };
      const f = fields[method];
      if (f) enqueue(f(args), timestamp, method === "track" ? eventId(String(args[0]), args[2] as TrackOptions | undefined) : uuidv7());
    },
  };
}

export type Client = ReturnType<typeof createClient>;
