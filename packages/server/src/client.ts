import { clientIp, decodeOlConsent, decodeOlId, parseCookies, vendorCookies, type IpOptions } from "@olanva/cookies";
import { deriveEventId, uuidv7 } from "@olanva/ids";

export const VERSION = "0.2.1"; // x-release-please-version

export type OlanvaOptions = {
  // The collector's base URL.
  endpoint: string;
  writeKey: string;
  // Omit only for a source set to auth "writeKey" (D3).
  secret?: string;
  // Needed only to derive event ids from a dedupKey (D8).
  workspaceId?: string;
  ip?: IpOptions;
  flushAt?: number;
  flushInterval?: number;
  maxRetries?: number;
  // How long one request may take, in ms, before it is tried again.
  timeout?: number;
  onError?: (err: Error, events: unknown[]) => void;
};

type Props = Record<string, unknown>;
type Who = { userId?: string; anonymousId?: string };
export type EventOptions = Who & {
  dedupKey?: string;
  timestamp?: Date | string;
  // Purposes granted for this event. Without them the router uses the
  // profile's consent, or necessary only (D31).
  // answered: the person chose these, so their profile keeps the choice for events with no consent (D31).
  consent?: { purposes: string[]; answered?: boolean };
  context?: Props;
};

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
// The same, with the options a call outside a request must carry.
export type TrackWithArgs<O> = keyof Plan extends never
  ? [event: string, properties: Props, o: O]
  : { [E in keyof Plan]: [event: E, properties: Plan[E], o: O] }[keyof Plan];

type Out = Props & { messageId: string; type: string };

// A Fetch Request or a Node IncomingMessage.
export type AnyRequest =
  | { headers: { get(name: string): string | null } }
  | { headers: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function headerGetter(req: AnyRequest): (name: string) => string | undefined {
  const h = req.headers;
  if (typeof (h as { get?: unknown }).get === "function") {
    return (name) => (h as { get(n: string): string | null }).get(name) ?? undefined;
  }
  return (name) => {
    const v = (h as Record<string, string | string[] | undefined>)[name.toLowerCase()];
    return Array.isArray(v) ? v.join(", ") : v;
  };
}

// How many of these go in one request: up to 100, and under the 500 KB the collector takes.
function fits(queue: Out[]): number {
  let bytes = 0;
  const over = queue
    .slice(0, 100)
    .findIndex((e) => (bytes += new TextEncoder().encode(JSON.stringify(e)).length + 1) > 450 * 1024);
  return over === -1 ? 100 : Math.max(over, 1);
}

export function createOlanva(opts: OlanvaOptions) {
  const flushAt = opts.flushAt ?? 20;
  const interval = opts.flushInterval ?? 1000;
  const maxRetries = opts.maxRetries ?? 5;
  const timeout = opts.timeout ?? 10_000;
  const url = `${opts.endpoint.replace(/\/$/, "")}/v1/batch`;
  const auth = `Basic ${btoa(`${opts.writeKey}:${opts.secret ?? ""}`)}`;
  let queue: Out[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;

  const fail = (message: string, events: unknown[]) => {
    const err = new Error(`olanva: ${message}`);
    if (opts.onError) opts.onError(err, events);
    else console.error(err.message, `(${events.length} events dropped)`);
  };

  async function send(batch: Out[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let res: Response | undefined;
      try {
        res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: auth },
          body: JSON.stringify({ batch, sentAt: new Date().toISOString() }),
          signal: AbortSignal.timeout(timeout),
        });
      } catch {
        // A network error or no answer in time, retried. One that got there after all counts once, by its id.
      }
      if (res?.ok) return;
      if (res?.status === 400) {
        // Drop the one bad event and send the rest.
        const err = (await res.json().catch(() => ({}))) as { index?: unknown; error?: string };
        const i = typeof err.index === "number" ? err.index : -1;
        if (i < 0 || !batch[i]) return fail(`batch rejected: ${err.error ?? "400"}`, batch);
        fail(`event rejected: ${err.error ?? "invalid"}`, [batch[i]]);
        batch = batch.filter((_, j) => j !== i);
        if (batch.length === 0) return;
        attempt--;
        continue;
      }
      const retryable = !res || res.status >= 500 || res.status === 408 || res.status === 429;
      if (!retryable) return fail(`collector answered ${res!.status}`, batch);
      if (attempt >= maxRetries) return fail(`gave up after ${attempt + 1} attempts`, batch);
      await new Promise((r) => setTimeout(r, Math.min(200 * 2 ** attempt, 10_000)));
    }
  }

  // Sends everything queued so far. Await it before a serverless handler returns.
  function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    const prev = running ?? Promise.resolve();
    const next = prev.then(async () => {
      while (queue.length) await send(queue.splice(0, fits(queue)));
    });
    running = next.finally(() => {
      if (running === next) running = undefined;
    });
    return running;
  }

  function enqueue(type: string, fields: Props, o: EventOptions, eventName?: string, fallbackId?: string): string {
    if (o.userId === undefined && o.anonymousId === undefined)
      throw new Error("olanva: an event needs a userId or anonymousId");
    let messageId: string;
    if (o.dedupKey !== undefined) {
      if (!opts.workspaceId) throw new Error("olanva: a dedupKey needs the workspaceId option");
      messageId = deriveEventId(opts.workspaceId, eventName ?? type, o.dedupKey);
    } else messageId = fallbackId ?? uuidv7();
    const ts = o.timestamp === undefined ? new Date() : new Date(o.timestamp);
    const context: Props = { ...o.context, library: { name: "@olanva/server", version: VERSION } };
    if (o.consent)
      context["consent"] = { purposes: o.consent.purposes, signals: o.consent.answered ? { answered: true } : {} };
    queue.push({
      type,
      ...fields,
      messageId,
      ...(o.userId === undefined ? {} : { userId: o.userId }),
      ...(o.anonymousId === undefined ? {} : { anonymousId: o.anonymousId }),
      timestamp: ts.toISOString(),
      context,
    });
    if (queue.length >= flushAt) void flush();
    else if (timer === undefined) {
      timer = setTimeout(() => void flush(), interval);
      (timer as { unref?: () => void }).unref?.();
    }
    return messageId;
  }

  // The browser's identity, consent, cookies and page, read from a request (B20).
  function fromRequest(req: AnyRequest, ro: { remoteAddress?: string } = {}) {
    const get = headerGetter(req);
    const cookies = parseCookies(get("cookie"));
    const olId = decodeOlId(cookies["ol_id"]);
    const olConsent = decodeOlConsent(cookies["ol_consent"]);
    const peer = ro.remoteAddress ?? (req as { socket?: { remoteAddress?: string } }).socket?.remoteAddress;
    const ip = clientIp(get, peer, opts.ip);
    const ua = get("user-agent");

    const vendor: Props = vendorCookies(cookies);
    const clickIds: Props = {};
    const clickSeen: Props = {};
    // B10: 90 days from the landing page. When each was first seen, for Meta's fbc (B47).
    for (const [k, v] of Object.entries(olId?.c ?? {})) {
      if (v && Date.now() - v.t <= 90 * 864e5) {
        clickIds[k] = v.v;
        clickSeen[k] = v.t;
      }
    }

    const context: Props = {};
    if (olId?.s) context["session"] = { id: olId.s.id, startedAt: new Date(olId.s.st).toISOString() };
    // The cookie's purposes already have GPC applied. The signal goes on for vendors that take it.
    if (olConsent) context["consent"] = { purposes: olConsent.p, signals: get("sec-gpc") === "1" ? { gpc: true } : {} };
    if (Object.keys(clickIds).length) Object.assign(context, { clickIds, clickSeen });
    if (Object.keys(vendor).length) context["cookies"] = vendor;
    if (ip) context["ip"] = ip;
    if (ua) context["userAgent"] = ua;
    const page = pageOf(req, get);
    if (page) context["page"] = { url: page };

    // The identity cookie's id. Without it, an event with no id of its own gets one shared
    // by this request's events and marked ephemeral, as the browser does (B5).
    const ephemeralId = olId ? undefined : uuidv7();
    const anonymousId = olId?.a ?? ephemeralId!;
    const headerId = get("x-ol-event-id");
    let pageEventId = headerId && UUID.test(headerId) ? headerId.toLowerCase() : undefined;
    const withRequest = (o: EventOptions): EventOptions => {
      const bare = !olId && o.userId === undefined && o.anonymousId === undefined;
      return {
        ...(olId || bare ? { anonymousId } : {}),
        ...o,
        context: { ...context, ...(bare ? { ephemeral: true } : {}), ...o.context },
      };
    };

    return {
      anonymousId,
      context,
      // The first track without a dedupKey reuses the page's x-ol-event-id (B23).
      track: (...[event, properties = {}, o = {}]: TrackArgs<EventOptions>) => {
        const id = o.dedupKey === undefined ? pageEventId : undefined;
        if (id) pageEventId = undefined;
        return enqueue("track", { event, properties }, withRequest(o), event, id);
      },
      identify: (userId: string, traits: Props = {}, o: EventOptions = {}) =>
        enqueue("identify", { traits }, withRequest({ ...o, userId })),
      page: (name?: string, properties: Props = {}, o: EventOptions = {}) =>
        enqueue("page", { ...(name === undefined ? {} : { name }), properties }, withRequest(o)),
    };
  }

  return {
    fromRequest,
    track: (...[event, properties, o]: TrackWithArgs<EventOptions>) =>
      enqueue("track", { event, properties }, o, event),
    identify: (traits: Props, o: EventOptions) => enqueue("identify", { traits }, o),
    page: (name: string | undefined, properties: Props, o: EventOptions) =>
      enqueue("page", { ...(name === undefined ? {} : { name }), properties }, o),
    group: (groupId: string, traits: Props, o: EventOptions) => enqueue("group", { groupId, traits }, o),
    alias: (previousId: string, o: EventOptions & { userId: string }) => enqueue("alias", { previousId }, o),
    flush,
  };
}

// The page the request came from, which ad tools ask for with a sale on a site. A Referer of another
// site is where they were before, such as a checkout, so then it is the address asked for.
function pageOf(req: AnyRequest, get: (name: string) => string | undefined): string | undefined {
  const host = get("x-forwarded-host")?.split(",")[0]!.trim() || get("host");
  const asked = (req as { url?: string }).url;
  const at =
    asked && URL.canParse(asked)
      ? new URL(asked)
      : host && asked?.startsWith("/") && URL.canParse(`https://${host}${asked}`)
        ? new URL(`https://${host}${asked}`)
        : undefined;
  const from = get("referer");
  const own = new Set([host, at?.host]);
  if (from && URL.canParse(from) && own.has(new URL(from).host)) return from;
  // Its query can hold what only the server should see.
  return at ? `${at.origin}${at.pathname}` : undefined;
}

export type Olanva = ReturnType<typeof createOlanva>;
