import type { Socket } from "node:net";
import type { z } from "zod";
import type { Hashed, HashKind } from "./pii.js";
import type { ColType, Columns, Row } from "./rows.js";
import { offlineOf, type Offline } from "@olanva/spec/standard";

// The destination module contract (D6, prd/architecture.md, Destination module).

export type Path = "server" | "browser";
export type CspDirective = "script-src" | "connect-src" | "img-src" | "frame-src";

// An event as the router hands it to a module: the wire format plus its id.
export type RoutedEvent = Record<string, unknown> & { messageId: string; type: string; event?: string };

export type Issue = { field: string; message: string };

export type SendError = {
  message: string;
  // The vendor field the error names, when it names one (B132).
  field?: string;
  status?: number;
  body?: unknown;
};

export type Result =
  // skipped: the vendor does not have the person, so nothing was sent and nothing is retried.
  | { ok: true; response?: unknown; skipped?: string }
  // signIn: the key or token is no good, so nothing gets through until someone gives another (B365).
  | { ok: false; retryable: boolean; signIn?: boolean; retryAfter?: Date; error: SendError };

// test: a test send through the vendor's test facility (B127), with the code the vendor gave.
// socket: a connection for what isn't http, held to what fetch may reach (B390). An installed plugin has none.
export type SendContext = {
  fetch: typeof fetch;
  socket?: (() => Socket) | undefined;
  now: () => Date;
  signal?: AbortSignal;
  test?: { code?: string };
};

// What a vendor said to a deletion request (B92). ref is the vendor's id for a queued one.
export type Erasure = { status: "requested" | "confirmed" | "failed"; ref?: string; message?: string };
// An identifier as the graph keeps it, with its hash as the raw log anchors by it (D12). The
// person's profiles come as type "profile".
export type ErasedId = { type: string; value: string; key: string };

// A warehouse (D34). Each call throws on failure, with the warehouse's own message.
export type Warehouse<S> = {
  // How often a run may write, where each write costs money. Every minute otherwise.
  everyMs?: number;
  // Every table the destination's schema has, with its columns.
  columns(settings: S, ctx: SendContext): Promise<Record<string, Columns>>;
  create(table: string, columns: Record<string, ColType>, settings: S, ctx: SendContext): Promise<void>;
  add(table: string, columns: Record<string, ColType>, settings: S, ctx: SendContext): Promise<void>;
  // Keyed by id: a present key is skipped, or replaced when upsert.
  write(
    table: string,
    columns: Record<string, ColType>,
    rows: Row[],
    opts: { upsert: boolean },
    settings: S,
    ctx: SendContext,
  ): Promise<void>;
  remove(table: string, column: string, values: string[], settings: S, ctx: SendContext): Promise<void>;
  // B113: rows of a read-only query, at most limit of them, each column by name.
  query?(sql: string, limit: number, settings: S, ctx: SendContext): Promise<Record<string, unknown>[]>;
};

// One audience member as a vendor gets it: its hashes by identifier type, or for an engagement
// tool its values, and the traits the destination chose (D25, D29).
export type MemberKey = "email" | "phone" | "user_id";
export type Member = Partial<Record<MemberKey, string[]>> & { traits?: Record<string, unknown> };
export type AudienceStatus = { status: string; size?: string; matchRate?: string; detail?: unknown };
// The people an add left out (D29). refused: the members, by place in the batch, the tool did not
// take, as it lacks them or refused them. The next sync tries them again. skipped: a count the tool
// gives without saying who, which the daily reconcile retries.
export type AddResult = { refused?: number[]; skipped?: number } | void;

// An ad audience (D25), or an engagement tool's (D29). Each call throws on failure, with the vendor's own message.
export type Audience<S> = {
  // delta: adds and removes. replace: the whole list each sync.
  mode: "delta" | "replace";
  batchSize: number;
  // The identifier types sent, each normalised and hashed as its kind (D14).
  keys: readonly { type: MemberKey; kind: HashKind }[];
  // An engagement tool: keys go as their normalised values, not hashed.
  plain?: true;
  // The traits each member carries, as the destination's settings choose them (B190).
  traits?(settings: S): string[];
  // delta: the vendor's id for a list of this name, found or made, then adds and removes.
  create?(name: string, settings: S, ctx: SendContext): Promise<string>;
  add?(list: string, members: Member[], settings: S, ctx: SendContext): Promise<AddResult>;
  remove?(list: string, members: Member[], settings: S, ctx: SendContext): Promise<void>;
  // replace: the whole list, made with its first members where the vendor needs some. Returns its id.
  replace?(list: string | null, name: string, members: Member[], settings: S, ctx: SendContext): Promise<string>;
  status?(list: string, settings: S, ctx: SendContext): Promise<AudienceStatus>;
};

// A known vendor error, matched on its message, with the fix in plain words (B132).
export type KnownError = { match: Pick<RegExp, "test">; field?: string; fix: string };

export type DestinationModule<S = Record<string, unknown>> = {
  name: string;
  title: string;
  // Ad destinations are protected items under approvals (D23).
  category: "ads" | "analytics" | "messaging" | "warehouse" | "other";
  settings: z.ZodType<S>;
  // Setting keys that hold credentials. Stored encrypted, never returned (B124).
  secrets: readonly string[];
  // How many days they last from when they are made, when they end by themselves (B283).
  secretDays?: number;
  defaultPath: Path;
  // What a new destination of this kind needs by default (ads need marketing).
  purposes?: readonly string[];
  // The event as this tool may see it, when not all of it (D42). Set by the host, never by a module.
  sees?(event: RoutedEvent): RoutedEvent;
  // False skips the event with reason `filter`, as GA4 does without its cookies (B43).
  filter?(event: RoutedEvent, settings: S): boolean;
  // Why this event is skipped, in plain words, or nothing to send it.
  skip?(event: RoutedEvent, settings: S): string | undefined;
  // Pure and synchronous, shared by both paths. Null means nothing to send. Never hashes.
  map(event: RoutedEvent, settings: S): unknown;
  // Payload paths the platform normalises and hashes after map (D14, B46).
  hashed?: readonly Hashed[];
  // The click ids and vendor cookies that help this vendor match a conversion (B130).
  // profile: what an event borrows from its profile when it lacks it (B185, B186, B363). The click id
  // last seen inside clickWindowMs before the event, and identifiers of these types it lacks.
  match?: {
    clickIds: readonly string[];
    cookies: readonly string[];
    profile?: { clickWindowMs?: number; ids: readonly string[] };
  };
  // Where in the vendor's own screens each setting comes from, shown when connecting (D19).
  guide?: readonly string[];
  // B90: asks the vendor to delete everything it holds on a person. Absent means not offered.
  erase?(ids: ErasedId[], settings: S, ctx: SendContext): Promise<Erasure>;
  // A requested deletion's status now, by its ref.
  erasureStatus?(ref: string, settings: S, ctx: SendContext): Promise<Erasure>;
  // Checks the credentials against the vendor without sending an event.
  check?(settings: S, ctx: SendContext): Promise<{ ok: boolean; message: string; field?: string }>;
  // The only event names the vendor takes, when it takes no others. A rule's `as` picks one.
  names?: readonly string[];
  // How the vendor takes test events (B127). marked: the live endpoint, with the event flagged as a test.
  // Absent means test is not available.
  testMode?: "test_event_code" | "validation_endpoint" | "validate_only" | "marked";
  validate(payload: unknown): Issue[];
  // Oldest event the vendor accepts, in milliseconds (B36).
  maxEventAgeMs: number;
  // Where a CRM's events have a limit of their own (B211).
  crmMaxEventAgeMs?: number;
  // Where a sale made off the site has one, by where it happened (B264).
  offlineMaxEventAgeMs?: { [K in Offline]?: number };
  errors?: readonly KnownError[];
  // What a server `sent` means for this vendor, for health (B129). Defaults to "sent".
  sentLabel?: string;
  // The vendor's purchase event, and the vendor names it gives standard events, so the console
  // can warn when a codeless rule reports revenue to it (B166).
  purchase?: { event: string; names: Readonly<Record<string, string>> };
  // Every event it gets counts as a conversion, so it takes only those a destination names, and with
  // none named its purchase alone (B268). "*" is not a name.
  onlyNamed?: true;
  // Has a prebuilt browser part, dist/browser/<name>.iife.js (D16).
  browser?: true;
  // Its script loads on every page the visitor allows it on, not only before its first event, as it keeps
  // the ad click from the page an ad opens (B368).
  everyPage?: true;
  // The only events it counts once when they come from the page and the server both. Left out, it tells
  // any two copies by their id (B40).
  pairs?: readonly string[];
  // The hosts the browser part loads from or sends to, by CSP directive, for the CSP report (B133).
  csp?(settings: S): Partial<Record<CspDirective, readonly string[]>>;
  // An app that is also a source, such as a CRM (B187). Its events never go back to the account they
  // came from, and a write that changes none of the record's values is skipped.
  app?: {
    // The account the credentials reach, as the source names the account an event came from.
    account(settings: S, ctx: SendContext): Promise<string>;
    // The record a payload writes and the values it sets.
    write(payload: unknown): { key: string; values: Record<string, unknown> };
    // The payload setting only these values.
    only(payload: unknown, values: Record<string, unknown>): unknown;
  };
  // Loaded from the raw log instead of routed (D34). Never has server or browser parts.
  warehouse?: Warehouse<S>;
  // Synced from audiences instead of routed (D25). An engagement tool's also takes the events its
  // destination names, by its server part (D29). Never has a browser part.
  audience?: Audience<S>;
  server?: {
    batchSize: number;
    // The most requests to have open with it at once, for a vendor that says. Sixteen when left out.
    lanes?: number;
    // One result per payload, in order.
    send(payloads: unknown[], settings: S, ctx: SendContext): Promise<Result[]>;
    // For a vendor that takes a request now and says later what it did with it (B367). Each result's
    // response has its request's id and place in it. Asked again until it knows, for a day.
    // Gives why each it threw away was, by place, or nothing while it doesn't know.
    settle?(requestId: string, settings: S, ctx: SendContext): Promise<Map<number, string> | undefined>;
  };
};

export function defineDestination<S>(m: DestinationModule<S>): DestinationModule<S> {
  return m;
}

// The standard reading of an HTTP answer for a whole batch (B31, B32, B33).
export async function resultFromResponse(res: Response, now: () => Date = () => new Date()): Promise<Result> {
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON, keep the text
  }
  if (res.ok) return { ok: true, response: { status: res.status, body } };
  const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
  const after = res.status === 429 ? wait(res.headers, now()) : undefined;
  return {
    ok: false,
    retryable,
    ...(after ? { retryAfter: after } : {}),
    error: { message: vendorMessage(body) ?? `HTTP ${res.status}`, status: res.status, body },
  };
}

// When a vendor says to come back, by whichever name it says it: Retry-After, or Braze's or Brevo's own.
const wait = (h: Headers, now: Date) =>
  retryAfter(h.get("retry-after") ?? h.get("x-ratelimit-retry-after") ?? h.get("x-sib-ratelimit-reset"), now);

// Seconds or an HTTP date.
export function retryAfter(header: string | null, now: Date): Date | undefined {
  if (!header) return undefined;
  if (/^\d+$/.test(header.trim())) return new Date(now.getTime() + Number(header.trim()) * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : new Date(at);
}

function vendorMessage(body: unknown): string | undefined {
  if (typeof body === "string") return body.slice(0, 500) || undefined;
  if (typeof body !== "object" || body === null) return undefined;
  const b = body as Record<string, unknown>;
  const e = b["error"];
  if (typeof e === "string") return e;
  if (typeof e === "object" && e !== null && typeof (e as Record<string, unknown>)["message"] === "string") {
    return (e as Record<string, string>)["message"];
  }
  return typeof b["message"] === "string" ? (b["message"] as string) : undefined;
}

export function parseDuration(s: string): number {
  const m = /^(\d+)(s|m|h|d)$/.exec(s);
  if (!m) throw new Error(`bad duration ${s}`);
  return Number(m[1]) * { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 }[m[2] as "s" | "m" | "h" | "d"];
}

// The oldest an event may be for a module, a CRM's or an offline sale's own limit where it has one.
export function maxAge(
  module: Pick<DestinationModule<any>, "maxEventAgeMs" | "crmMaxEventAgeMs" | "offlineMaxEventAgeMs">,
  body: Record<string, unknown>,
): number {
  const off = offlineOf(body);
  const own = off && module.offlineMaxEventAgeMs?.[off];
  if (own !== undefined) return own;
  const crm = (body["context"] as { connector?: { crm?: boolean } } | undefined)?.connector?.crm;
  return crm && module.crmMaxEventAgeMs !== undefined ? module.crmMaxEventAgeMs : module.maxEventAgeMs;
}

// For a vendor that refuses a whole batch and names the bad events by place: each named event goes
// dead with the answer, and the rest go again, up to rounds times, then wait for a later try.
// Places count within each request.
export async function dropBlamed(
  payloads: unknown[],
  post: (batch: unknown[]) => Promise<Result>,
  blamed: (r: Result) => Set<number>,
  rounds = 5,
): Promise<Result[]> {
  const out: Result[] = new Array(payloads.length);
  let left = payloads.map((_, i) => i);
  for (let round = 1; ; round++) {
    const r = await post(left.map((i) => payloads[i]));
    const bad = blamed(r);
    if (bad.size === 0 || bad.size >= left.length) {
      for (const i of left) out[i] = r;
      return out;
    }
    const dead: Result = r.ok ? r : { ok: false, retryable: false, error: r.error };
    // Out of rounds: the named go dead, and the rest wait for a later try rather than die for them.
    if (round === rounds) {
      for (const [place, i] of left.entries()) out[i] = bad.has(place) ? dead : r.ok ? r : { ...r, retryable: true };
      return out;
    }
    left = left.filter((i, place) => (bad.has(place) ? ((out[i] = dead), false) : true));
  }
}
