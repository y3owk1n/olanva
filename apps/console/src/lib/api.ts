import type { Permission } from "@olanva/plugin-kit/permissions";
// The admin API, same origin. Sessions ride on the cookie Better Auth sets.

export type Issue = { path: string; message: string };

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: Issue[] = [],
  ) {
    super(message);
  }
}

// An ad blocker stops any address with "ad" or "ads" as a word in it, and people name their tools
// google-ads. Written with its first letter as a code the word is the same to the server.
const quiet = (path: string) => path.replace(/(?<=[/_-])a(?=ds?(?:[/_?-]|$))/gi, "%61");

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(quiet(path.startsWith("/api/") ? path : `/api/v1${path}`), {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? null : JSON.stringify(body),
  }).catch(() => {
    throw new ApiFailure(
      0,
      navigator.onLine
        ? "The request never left your browser, or Olanva didn't answer. If you use an ad blocker, allow this address in it and try again"
        : "You're offline. Try again once you're back",
    );
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new ApiFailure(
      res.status,
      data?.error?.message ?? data?.message ?? `the server answered ${res.status}`,
      data?.error?.issues ?? [],
    );
  return data as T;
}

export const get = <T>(path: string) => call<T>("GET", path);

export type Role = "owner" | "marketer" | "privacy" | "viewer" | "reports";
export type Workspace = {
  id: string;
  name: string;
  kind: "shop" | "leads" | "both";
  buyers: "people" | "companies" | "both";
  currency: string | null;
  approvals: "off" | "all" | "protected";
  role: Role;
  approver: boolean;
  group: string | null;
  groupId: string | null;
  rules: Rules;
  shared?: true;
};
// B312: what the company asks of a workspace, at the least.
export type Rules = { approvals: "off" | "protected" | "all"; consent: boolean };
// B243: one workspace at a glance. Hours run oldest to newest.
export type Overview = {
  id: string;
  hours: number[];
  events: number;
  lastEventAt: string | null;
  alerts: string[];
  failed: { name: string; title: string; count: number }[];
  changes: number;
  destinations: { name: string; module: string; title: string; enabled: boolean; stopped: boolean }[];
  sources: { id: string; name: string; module: string | null }[];
};
// owesTwoStep: everyone here has a second step, and they still have to add theirs (B298).
export type Me = { email: string; instanceAdmin: boolean; mail: boolean; twoStep: boolean; owesTwoStep: boolean };

export type PrivacyRequest = {
  id: string;
  kind: "erase" | "export";
  type: string;
  status: "queued" | "running" | "done" | "failed";
  actor: string;
  createdAt: string;
  file: boolean;
  report: {
    error?: string;
    profile?: string | null;
    identifiers?: number;
    destinations?: { destination: string; title: string; status: string; message?: string }[];
    events?: number;
    sends?: number;
  } | null;
};

export type Path = "server" | "browser" | "both";
// Mapping overrides (D21), as @olanva/config's schema has them.
export type Scalar = string | number | boolean;
export type Condition =
  | { path: string; op: "equals"; value: Scalar }
  | { path: string; op: "in"; values: Scalar[] }
  | { path: string; op: "exists" | "missing" };
export type Transform =
  | { op: "lowercase" | "uppercase" | "trim" | "toNumber" | "toString" }
  | { op: "multiply" | "divide"; by: number }
  | { op: "round"; digits: number }
  | { op: "default"; value: Scalar }
  | { op: "join"; separator: string }
  | { op: "pick"; field: string };
export type FieldRule = { to: string; from?: string; value?: Scalar; transforms?: Transform[]; when?: Condition };
export type Rule = { off?: true; path?: Path; as?: string; when?: Condition; fields?: FieldRule[] };
export type Destination = {
  module: string;
  connection?: string;
  settings: Record<string, unknown>;
  purposes: string[];
  enabled: boolean;
  events?: Record<string, Rule>;
  // Only what comes from these, as site:shop.example or source:<name> (B343).
  from?: string[];
};
// A property schema as the plan editor reads it. Other JSON Schema keywords are kept as they are.
export type PropertySchema = { type?: string | string[]; [k: string]: unknown };
export type PlanEntry = {
  onViolation?: "flag" | "block";
  properties?: {
    type: "object";
    properties?: Record<string, PropertySchema>;
    required?: string[];
    [k: string]: unknown;
  };
  unplanned?: "allow" | "flag" | "block";
  personal?: string[];
  [k: string]: unknown;
};
export type ViolationRule = {
  event: string;
  rule: string;
  action: "flag" | "block";
  message: string;
  sample: unknown;
  lastSeenAt: string;
  total: number;
  days: { day: string; count: number }[];
};
export type UrlMatch = {
  host?: string;
  path?: { op: "equals" | "prefix" | "contains"; value: string };
  query?: { param: string; value?: string };
  regex?: string;
};
export type Extractor =
  | { from: "url"; part: "href" | "path" | "host" | "hash" }
  | { from: "query"; param: string }
  | { from: "text"; selector?: string; number?: boolean }
  | { from: "attribute"; name: string; selector?: string; number?: boolean }
  | { from: "dataLayer"; key: string }
  | { from: "constant"; value: string | number | boolean };
export type Trigger =
  | { on: "page"; url: UrlMatch }
  | { on: "click" | "visible"; selector: string; url?: UrlMatch }
  | { on: "submit"; selector: string; url?: UrlMatch; identify?: { field: string; kind: "email" | "phone" } }
  | { on: "dataLayer"; event: string };
export type CodelessRule = { event: string; trigger: Trigger; properties: Record<string, Extractor>; enabled: boolean };
export type Config = {
  v: 1;
  plan: Record<string, PlanEntry>;
  destinations: Record<string, Destination>;
  consent?: unknown;
  identity?: unknown;
  rules: Record<string, CodelessRule>;
  rollups?: Record<string, string[]>;
  audiences?: Record<string, Audience>;
  traitQueries?: Record<string, TraitQuery>;
};

// D25: an audience rule, the closed shape config takes.
export type TraitOp =
  | "equals"
  | "in"
  | "contains"
  | "exists"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "before"
  | "after"
  | "withinDays"
  | "olderThanDays";
export type EventCondition = {
  event: string;
  days: number;
  count?: { atLeast: number } | { atMost: number };
  valueSum?: { over: number; currency?: string };
  where?: Record<string, string>;
};
export type TraitCondition = {
  trait: string;
  op: TraitOp;
  value?: string | number | boolean | (string | number | boolean)[];
  days?: number;
};
export type AudienceRule =
  | { all: AudienceRule[] }
  | { any: AudienceRule[] }
  | { not: AudienceRule }
  | EventCondition
  | TraitCondition
  | { audience: string };
export type Audience = { name: string; rule: AudienceRule; destinations: string[] };
export type TraitQuery = { warehouse: string; sql: string; match: string; every: "1h" | "6h" | "1d" };
// B115: an audience as it runs, with what each vendor last reported.
export type AudienceStatus = {
  key: string;
  name: string;
  size: number | null;
  evaluatedAt: string | null;
  lastError: string | null;
  destinations: {
    destination: string;
    lastSyncAt: string | null;
    vendor: { status: string; size?: string; matchRate?: string; detail?: unknown; at: string } | null;
    lastError: string | null;
    lastErrorAt: string | null;
  }[];
};
export type TraitQueryRun = {
  key: string;
  lastRunAt: string | null;
  rows: number | null;
  matched: number | null;
  lastError: string | null;
};

export type Change = {
  item: string;
  change: "added" | "changed" | "removed";
  before: unknown;
  after: unknown;
  hash: string;
  protected: boolean;
  editedBy: string[];
  approvedBy: string[];
};
export type Draft = {
  revision: number;
  baseVersion: number;
  published: number;
  rebaseNeeded: boolean;
  approvals: Workspace["approvals"];
  config: Config;
  changes: Change[];
  // Emails of those who may approve (B227).
  approvers?: string[];
  // Things to know before publishing, such as a codeless rule reporting revenue (B166).
  warnings: { item: string; message: string }[];
  // Changes that can't go live yet, with the settings or tools each waits for (B293).
  unfinished: Record<string, { needs: string[] }>;
};

// One client's setup, to start another from (B292).
export type SetupPart = "tracking" | "tools" | "audiences" | "consent" | "page" | "alerts";
export type Setup = {
  olanva: "setup";
  version: 1;
  name: string;
  kind: Workspace["kind"];
  buyers: Workspace["buyers"];
  config: Pick<Config, "plan" | "destinations" | "audiences" | "rules" | "consent">;
  alerts: { name: string }[];
};
export type SetupLeft = { item: string; why: "here" | "tool" | "person" | "fixed" };

export type JsonSchema = {
  type?: string;
  title?: string;
  description?: string;
  default?: unknown;
  format?: string;
  enum?: unknown[];
  examples?: unknown[];
  // Picked from the workspace's events, or a colour (D60).
  pick?: "event" | "colour";
  // Text of several lines.
  lines?: boolean;
  properties?: Record<string, JsonSchema>;
  required?: string[];
};
// D37: where a plugin stands in the plugin index. Built-ins come with Olanva.
// A plugin the index lists that isn't installed here yet (B239).
export type Listed = {
  package: string;
  kind: "destination" | "source";
  name: string;
  title: string;
  category: Module["category"];
  description: string;
  owner: string;
  repo: string;
  latest: Latest | null;
};
export const mayUse = (t: { plugin: PluginOf | null }, workspace: string) =>
  !t.plugin?.workspaces || t.plugin.workspaces.includes(workspace);
// What a plugin says one of its tools does (B201).
export type Declared = {
  kind: "destination" | "source";
  name: string;
  title: string;
  hosts: string[];
  purposes: string[];
  personal?: boolean;
  hostSettings?: string[];
  browser?: string;
};
// What one asks for, and where its updates are.
export type Asked = { modules: Declared[]; updates?: string; source?: string };
// Where a listed plugin's file is.
export type Latest = { version: string; url: string; integrity: string };
export type InstalledPlugin = {
  package: string;
  // A packed plugin, or a tool file with no code (B284).
  kind: "file" | "tool";
  // A newer version found where its updates are (B289).
  newer: Latest | null;
  checkedAt: string | null;
  // The link it was added from.
  link: string | null;
  version: string;
  integrity: string;
  modules: Asked;
  // What an admin turned on for this version (B287).
  allowed: Permission[];
  installedBy: string;
  installedAt: string;
  // The versions it had before, newest first, to go back to (B290).
  earlier: {
    version: string;
    integrity: string;
    modules: Asked;
    allowed: Permission[];
    installedAt: string;
    replacedAt: string;
  }[];
  // The last time its code was stopped for running too long.
  trouble: { reason: string; at: string } | null;
  // The ids of its tools.
  tools: string[];
  // Every workspace that uses it, which removing it waits on.
  usedBy: { id: string; name: string }[];
  // The ids that may use it, or null for every workspace.
  workspaces: string[] | null;
  status: "loaded" | "refused" | "loading" | "off";
  reason?: string;
};
// A tool of an installed plugin that isn't running. off: an admin turned it off.
export type StoppedTool = {
  kind: "destination" | "source";
  name: string;
  title: string;
  package: string;
  off: boolean;
};
// workspaces: the user's own that may use it, or null for every one (B245).
// A plugin's tool is known as package:name. Its name alone is what people see (B359).
export const shortName = (id: string) => id.slice(id.lastIndexOf(":") + 1);
export type PluginOf = { package: string; description: string | null; workspaces: string[] | null };
export type Module = {
  // The plugin that adds it, unless it comes with Olanva.
  plugin: PluginOf | null;
  // Where its code can be read (B357).
  code: string | null;
  name: string;
  title: string;
  category: "ads" | "analytics" | "messaging" | "warehouse" | "other";
  defaultPath: Path;
  browser: boolean;
  pairs: string[] | null;
  secrets: string[];
  sentLabel: string | null;
  // What a new destination of this kind needs, such as marketing for ads.
  purposes: string[];
  testMode: "test_event_code" | "validation_endpoint" | "validate_only" | "marked" | null;
  // The only names the vendor takes, so a rule picks one rather than typing it.
  names: string[] | null;
  // What the vendor calls the standard events, such as Order Completed: Purchase.
  arrivesAs: Record<string, string> | null;
  // The one event it takes until others are named, as each it gets counts as a conversion.
  onlyNamed: string | null;
  // Where each setting comes from in the vendor's own screens.
  guide: string[];
  // Whether the credentials can be checked against the vendor without an event.
  checks: boolean;
  // Takes audiences, or answers trait queries.
  audience: boolean;
  // An engagement tool, which also takes the events its destination names.
  events: boolean;
  queries: boolean;
  settings: JsonSchema;
};
export type Connection = {
  name: string;
  module: string;
  hints: Record<string, string>;
  updatedBy: string;
  updatedAt: string;
};

export type ChecklistItem = {
  id: string;
  half: "engineer" | "marketer";
  title: string;
  done: boolean;
  ok: boolean;
  lastSeenAt: string | null;
  missing?: string;
  warning?: string;
};
export type Checklist = { conversion: string; complete: boolean; items: ChecklistItem[] };

// person is their name or email, when known. page, products and value say what it was about.
export type EventRow = {
  eventId: string;
  source: string;
  receivedAt: string;
  type: string;
  name: string | null;
  anonymousId: string | null;
  userId: string | null;
  person: string | null;
  page: string | null;
  came: { channel: string; campaign: string | null } | null;
  products: { id: string; name: string | null }[];
  value: number | null;
  currency: string | null;
};
export type Delivery = {
  destination: string;
  path: "server" | "browser";
  status: string;
  label: string;
  skipReason: string | null;
  attempts: number;
  nextAt: string | null;
  fallback: boolean;
  configVersion: number;
  payload: unknown;
  response: unknown;
  error: { message?: string; field?: string; fix?: string } | null;
  updatedAt: string;
};
export type EventDetail = {
  eventId: string;
  copies: {
    source: string;
    receivedAt: string;
    configVersion: number;
    profileId: string | null;
    body: Record<string, unknown>;
  }[];
  deliveries: Delivery[];
  notSent: NotSent[];
};
// B234: a destination that took no copy, and why.
export type NotSent = {
  destination: string;
  module: string;
  why: "off" | "not listed" | "elsewhere" | "renewal" | "warehouse" | "audiences" | "later";
  reason: string;
};

export type Profile = {
  id: string;
  createdAt: string;
  identifiers: { type: string; value: string; firstSeen: string; lastSeen: string }[];
  traits: Record<string, { value: unknown; source: string; at: string }>;
  consent: Record<string, { granted: boolean; source: string; at: string }>;
  clickIds: Record<string, { value: string; capturedAt: string }>;
  refused: { type: string; value: string; reason: string; count: number; lastSeenAt: string }[];
};
export type Named = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  userId: string | null;
};
// B273: what they last did, what they kept of what they spent, and what first brought them.
export type RecentPerson = Named & {
  lastSeenAt: string | null;
  did: { type: string; name: string | null } | null;
  spent: number;
  orders: number;
  came: { channel: string; campaign: string | null } | null;
};

export type ProfileActivity = {
  id: string;
  currency: string | null;
  counts: { event: string; count: number; value: number; unrated: string[]; lastDay: string }[];
  recent: { eventId: string; receivedAt: string; type: string; name: string | null; source: string }[];
  audiences: { audience: string; name: string; joinedAt: string }[];
};

export type AudienceMembers = { total: number; members: (Named & { joinedAt: string })[]; next: string | null };

export type PathCounts = { total: number; statuses: Record<string, number>; skipped: Record<string, number> };
export type Traffic = { events: number; beforeConsent: number; visitors: number };
export type MatchShares = { conversions: number; clickId: number; email: number; cookie: number };
export type HealthDay = { day: string; sent: number; failed: number; skipped: number; waiting: number };
export type Health = {
  // Each destination's week, today last.
  days: Record<string, HealthDay[]>;
  at: string;
  windows: Record<"24h" | "7d", Record<string, { title: string; paths: Record<string, PathCounts> }>>;
  traffic: Record<"24h" | "7d", Traffic>;
  match: Record<string, { week: MatchShares; before: MatchShares; warnings: string[] }>;
  csp: { destination: string; host: string; directive: string; count: number; lastSeenAt: string }[];
  rules: { id: string; event: string; enabled: boolean; days: { day: string; count: number }[]; silent: boolean }[];
};

export type Version = {
  version: number;
  kind: string;
  author: string;
  publishedAt: string;
  changes: { item: string; change: string }[];
  note: string | null;
};
export type AuditEntry = {
  id: number;
  actor: string;
  at: string;
  action: string;
  target: string | null;
  detail: unknown;
};

export type AlertRule = {
  id: string;
  name: string;
  kind: "dead" | "volume" | "silence" | "drop" | "waste" | "goal";
  currency: string | null;
  destination: string | null;
  source: string | null;
  event: string | null;
  window: string;
  threshold: number;
  direction: "above" | "below";
  emails: string[];
  slackHint: string | null;
  chat: "slack" | "discord" | null;
  enabled: boolean;
};
export type Alert = {
  id: number;
  ruleId: string;
  openedAt: string;
  closedAt: string | null;
  value: number;
  message: string;
};
export type Replay = {
  id: number;
  requestedBy: string;
  destinations: string[];
  mode: "dead" | "range";
  status: string;
  report: Record<string, unknown> | null;
  createdAt: string;
  finishedAt: string | null;
};
export type Source = {
  // An ad account's cost over 30 days, and how its last read went (B257).
  cost?: { spend: number | null; currency: string | null; readAt: string | null; error: string | null };
  // One that runs on the websites: how many events it tracked in 30 days, and its last (B340).
  page?: { month: number; at: string | null };
  // It is the consent banner, and counts nothing itself (B360).
  asks?: true;
  id: string;
  name: string;
  type: "browser" | "server" | "connector";
  writeKey: string;
  origins: string[];
  auth: "secret" | "writeKey";
  country: string | null;
  // What it charges in when an event names no currency (D39).
  currency: string | null;
  // A connected app (D27).
  module: string | null;
  connection: string | null;
  settings: Record<string, unknown>;
  // What its order and customer ids begin with, when an earlier source numbers its own the same (B344).
  apart: string | null;
  // Nothing comes in from it since then, until it goes on (B345).
  pausedAt: string | null;
  // B224: its last event in the past week, and how many in the last day.
  lastEventAt: string | null;
  lastDay: number;
  everSent: boolean;
  // A website's tag, ready to paste.
  tag: string | null;
  // B229: the subdomain a website collects on when it can't forward /_e/, and where its DNS points.
  collectHost: string | null;
  // Addresses whose visits aren't counted (B315).
  ignore: string[];
  collector?: string | null;
};
// B342: what would change without a source.
export type Removal = {
  lastDay: number;
  alone: string[];
  alerts: string[];
  tools: string[];
  onPage: string[];
  waits: string | null;
  keyed: boolean;
};
// B342: one that brings nothing in any more. canReturn: whether it can go on as it was.
export type RemovedSource = {
  id: string;
  name: string;
  type: Source["type"];
  module: string | null;
  removedAt: string;
  canReturn: boolean;
};
// A source connector in the catalogue, its settings as JSON Schema.
export type Connector = {
  plugin: PluginOf | null;
  code: string | null;
  name: string;
  title: string;
  kind: "webhook" | "pull" | "costs" | "page";
  about: string | null;
  tryIt: string | null;
  ownCode: string | null;
  asksConsent: boolean;
  secrets: string[];
  guide: string[];
  settings: JsonSchema;
};
// B189
export type SourceHealth = {
  lastOkAt: string | null;
  lastError: { message: string; at: string } | null;
  hookUrl?: string;
  days: { day: string; received: number; rejected: number; suppressed: number; bots: number; own: number }[];
  rejections: { reason: string; count: number; lastSeenAt: string; sample: string | null }[];
};
// until: when it ends by itself. group: the one it comes from, when it isn't their own.
export type MemberRow = {
  userId: string;
  email: string;
  name: string;
  role: Role;
  approver: boolean;
  until: string | null;
  group?: string | null;
  directory?: boolean;
};
export type Group = {
  id: string;
  name: string;
  workspaces: { id: string; name: string }[];
  people: MemberRow[];
  directory: DirectoryRule[];
};
export type DirectoryRule = { name: string; role: Role; approver: boolean };
export type ApiKey = {
  id: string;
  name: string;
  last4: string;
  reports: boolean;
  createdAt: string;
  lastUsedAt: string | null;
};
