import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  pgView,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// Every table carries workspace_id from the start (D22).

// B306: a brand, a region or a client with several workspaces. A role on it is a role in each of
// them. For the whole instance, so no workspace and no row policy.
// rules is what every workspace in it has to keep to (B312).
export const workspaceGroups = pgTable("workspace_groups", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  rules: jsonb().$type<Partial<Rules>>().notNull().default({}),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

// approvals is the least a workspace may ask for before publishing. consent: every tool waits for a
// yes from the visitor.
export type Rules = { approvals: "off" | "protected" | "all"; consent: boolean };

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    // D23: off, every draft, or drafts touching protected items.
    approvals: text({ enum: ["off", "all", "protected"] })
      .notNull()
      .default("off"),
    // Decides the main conversion the checklist looks for (B170).
    kind: text({ enum: ["shop", "leads", "both"] })
      .notNull()
      .default("shop"),
    // Who buys, for themselves or for where they work (B282). Either can be online or through leads.
    buyers: text({ enum: ["people", "companies", "both"] })
      .notNull()
      .default("people"),
    // What its reports are in, chosen by its people (D39). Null until they have.
    currency: text(),
    // What is left of 100 once the goods are paid for (B348). Null until its people say.
    margin: numeric(),
    // Bumped by every change to the draft. A save must name the one it started from.
    draftRevision: integer().notNull().default(0),
    groupId: uuid().references(() => workspaceGroups.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.groupId)],
);

// D39: the central bank's daily rates, how many of a currency one euro buys. The same for everyone.
export const fxRates = pgTable(
  "fx_rates",
  { currency: text().notNull(), day: date().notNull(), perEur: numeric().notNull() },
  (t) => [primaryKey({ columns: [t.currency, t.day] })],
);

// A rate a workspace sets itself, which wins over the bank's. From since on, one of currency is
// worth this many of inCurrency. A new one leaves the days before it alone.
export const workspaceRates = pgTable(
  "workspace_rates",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    currency: text().notNull(),
    since: date().notNull(),
    worth: numeric().notNull(),
    inCurrency: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.currency, t.since] })],
);

export const sources = pgTable("sources", {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id),
  name: text().notNull(),
  type: text({ enum: ["browser", "server", "connector"] }).notNull(),
  writeKey: text().notNull().unique(),
  // sha256 of the server secret, never the secret itself (B14).
  secretHash: text(),
  // "writeKey" lets Segment's server libraries in without a secret (D3).
  auth: text({ enum: ["secret", "writeKey"] })
    .notNull()
    .default("secret"),
  origins: text().array().notNull().default([]),
  // What its amounts are in when an event names no currency (D39).
  currency: text(),
  // ISO 3166 alpha-2, for phone numbers an event gives no country for (B45).
  country: text(),
  // A browser source's subdomain the collector is reached on, for a site that can't forward a path (D4, B229).
  collectHost: text().unique(),
  // Addresses whose visits are its own people's, as an office has (B315). One or a range.
  ignore: text().array().notNull().default([]),
  // A connector source (D27): its catalogue module, the connection holding its secrets, its settings.
  module: text(),
  connection: text(),
  settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  // Before its order and customer ids, when an earlier source of the same app numbers its own the same way (B344).
  apart: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  // Nothing comes in from it while set, and all else about it is kept (B345). resumedAt: when it last went on.
  pausedAt: timestamp({ withTimezone: true }),
  resumedAt: timestamp({ withTimezone: true }),
  // Nothing comes in from it since. The row stays, as what it brought is read with it (B342).
  removedAt: timestamp({ withTimezone: true }),
});

// A connector's last good run or webhook, its cursor, and its last error (B183, B189).
export const sourceState = pgTable("source_state", {
  sourceId: uuid()
    .primaryKey()
    .references(() => sources.id, { onDelete: "cascade" }),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id),
  cursor: jsonb(),
  // A pull's last start, and the lease one worker holds while it runs.
  lastRunAt: timestamp({ withTimezone: true }),
  runningUntil: timestamp({ withTimezone: true }),
  lastOkAt: timestamp({ withTimezone: true }),
  lastError: text(),
  lastErrorAt: timestamp({ withTimezone: true }),
});

// B257: what each ad campaign cost each day, as its platform last said.
export const adCosts = pgTable(
  "ad_costs",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    day: date().notNull(),
    campaignId: text().notNull(),
    campaign: text().notNull(),
    platform: text().notNull(),
    channel: text().notNull(),
    spend: doublePrecision().notNull(),
    currency: text().notNull(),
    clicks: bigint({ mode: "number" }).notNull().default(0),
    impressions: bigint({ mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.day, t.campaignId] }), index().on(t.workspaceId, t.day)],
);

// A CSV import, with the consent it declared (B188, B59).
export const imports = pgTable("imports", {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id),
  sourceId: uuid()
    .notNull()
    .references(() => sources.id),
  actor: text().notNull(),
  file: text(),
  spec: jsonb().notNull(),
  rows: integer().notNull(),
  imported: integer().notNull(),
  skipped: integer().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull(),
});

// What a pull last saw of a record's consent fields, so only a change counts (B59, D31).
export const sourceRecords = pgTable(
  "source_records",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    record: text().notNull(),
    consent: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.record] })],
);

// Records a connector received and rejected, per day (B189).
export const sourceDays = pgTable(
  "source_days",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    received: integer().notNull().default(0),
    rejected: integer().notNull().default(0),
    // Dropped as an erased person's (B91).
    suppressed: integer().notNull().default(0),
    // Left out of everything (B315): what bots sent, and the workspace's own people.
    bots: integer().notNull().default(0),
    own: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.day] })],
);

// Why records were rejected, with the latest example (B180, B189).
export const sourceRejections = pgTable(
  "source_rejections",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    reason: text().notNull(),
    count: integer().notNull(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
    sample: text(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.reason] })],
);

export const ingestQueue = pgTable(
  "ingest_queue",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    eventId: text().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
    body: jsonb().notNull(),
    // For a browser source, whether the page posted to its own origin (Sec-Fetch-Site: same-origin), as the proxy recipes do.
    ownOrigin: boolean(),
    lockedUntil: timestamp({ withTimezone: true }),
  },
  // The router takes a workspace's own, in order.
  (t) => [index().on(t.workspaceId, t.id)],
);

// Raw log lines waiting to be written to the bucket. Filled in the same
// transaction as the queue, so an accepted event always reaches the log.
export const rawOutbox = pgTable(
  "raw_outbox",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
    line: jsonb().notNull(),
  },
  (t) => [index().on(t.receivedAt)],
);

// Event ids seen per source in the last 24 hours (B7). The worker prunes older rows.
export const ingestDedup = pgTable(
  "ingest_dedup",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    eventId: text().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.eventId] }), index().on(t.receivedAt)],
);

// The one shared draft per workspace (B152, D23).
export const drafts = pgTable("drafts", {
  workspaceId: uuid()
    .primaryKey()
    .references(() => workspaces.id),
  baseVersion: integer().notNull(),
  body: jsonb().notNull(),
  // Everyone who changed each item since the base version, so nobody approves their own change (D23).
  authors: jsonb().$type<Record<string, string[]>>().notNull().default({}),
  updatedBy: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull(),
});

// Published versions, numbered per workspace from 1 (B121).
export const configVersions = pgTable(
  "config_versions",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    version: integer().notNull(),
    body: jsonb().notNull(),
    kind: text({ enum: ["publish", "rollback"] }).notNull(),
    author: text().notNull(),
    publishedAt: timestamp({ withTimezone: true }).notNull(),
    changes: jsonb().$type<{ item: string; change: string }[]>().notNull(),
    note: text(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.version] })],
);

// Events as routed, kept for OLANVA_EVENT_RETENTION_DAYS (B34, B37).
export const events = pgTable(
  "events",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    eventId: text().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
    type: text().notNull(),
    name: text(),
    anonymousId: text(),
    userId: text(),
    ownOrigin: boolean(),
    // A page-scoped id, before or without the identity purpose (B5, B134).
    ephemeral: boolean().notNull().default(false),
    // properties.order_id, a column so search can use an index under row-level security.
    orderId: text(),
    configVersion: integer(),
    // The profile the event resolved to when routed (D13). A merge leaves it on the absorbed id.
    profileId: uuid(),
    // D25: this copy is the one of its event id a rollup counted (B176 pairs send two).
    counted: boolean().notNull().default(false),
    body: jsonb().$type<Record<string, unknown>>().notNull(),
  },
  (t) => [
    uniqueIndex().on(t.workspaceId, t.sourceId, t.eventId),
    index().on(t.workspaceId, t.profileId),
    index().on(t.workspaceId, t.eventId),
    index().on(t.workspaceId, t.anonymousId),
    index().on(t.workspaceId, t.userId),
    // One event's over some days, as every chart reads.
    index().on(t.workspaceId, t.name, t.receivedAt),
    index().on(t.workspaceId, t.receivedAt),
    // Pruning, across workspaces.
    index().on(t.receivedAt),
    // Search by order id (prd/architecture.md, Console).
    index().on(t.workspaceId, t.orderId),
  ],
);

export const DELIVERY_STATUSES = [
  "pending",
  "sent",
  "retrying",
  "dead",
  "skipped",
  "fired",
  "failed",
  "unconfirmed",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

// One row per event copy, destination and path. Only one non-skipped row per
// event id, destination and path, so each destination gets one delivery (B27, B30).
export const deliveries = pgTable(
  "deliveries",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    eventRow: bigint({ mode: "number" })
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    eventId: text().notNull(),
    destination: text().notNull(),
    path: text({ enum: ["server", "browser"] }).notNull(),
    status: text({ enum: DELIVERY_STATUSES }).notNull(),
    skipReason: text(),
    attempts: integer().notNull().default(0),
    nextAt: timestamp({ withTimezone: true }),
    // A worker is sending it, until then. Past it, the worker is gone and another may.
    leasedUntil: timestamp({ withTimezone: true }),
    firstAttemptAt: timestamp({ withTimezone: true }),
    // Waiting for this source's copy of the event (routeFrom, B27).
    waitingFor: text(),
    fallback: boolean().notNull().default(false),
    payload: jsonb(),
    response: jsonb(),
    lastError: jsonb().$type<{
      message?: string;
      field?: string;
      fix?: string;
      status?: number;
      body?: unknown;
      issues?: unknown;
    }>(),
    configVersion: integer().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("deliveries_one_active")
      .on(t.workspaceId, t.eventId, t.destination, t.path)
      .where(sql`${t.status} <> 'skipped'`),
    // What each destination has to send, so one with a long queue is never read through for another.
    index("deliveries_to_send")
      .on(t.workspaceId, t.destination, t.nextAt, t.id)
      .where(sql`${t.status} in ('pending', 'retrying') and ${t.path} = 'server'`),
    // Browser deliveries still without a receipt (B30).
    index("deliveries_unconfirmed")
      .on(t.createdAt)
      .where(sql`${t.status} = 'pending' and ${t.path} = 'browser'`),
    index().on(t.workspaceId, t.destination, t.createdAt),
    // What went wrong, which is little beside what didn't.
    index("deliveries_troubled")
      .on(t.workspaceId, t.destination, t.updatedAt)
      .where(sql`${t.status} in ('dead', 'failed', 'retrying')`),
    index().on(t.eventRow),
  ],
);

// A destination paused by a vendor's Retry-After (B33).
export const destinationState = pgTable(
  "destination_state",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    destination: text().notNull(),
    blockedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.destination] })],
);

// What Olanva last wrote to an app's record, so a write that changes nothing is skipped (B187).
export const destinationValues = pgTable(
  "destination_values",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    destination: text().notNull(),
    key: text().notNull(),
    values: jsonb().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.destination, t.key] })],
);

// Vendor credentials, encrypted with OLANVA_SECRET_KEY, never returned (B124).
export const connections = pgTable(
  "connections",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    module: text().notNull(),
    secrets: text().notNull(),
    // Last four characters of each secret, the only part ever shown.
    hints: jsonb().$type<Record<string, string>>().notNull(),
    updatedBy: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
    // A deleted connection keeps its row, without secrets, so its name is never reused (D32).
    deletedAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.name] })],
);

// reports sees what was sold and what brought it, and never who anyone is (B307).
export const ROLES = ["owner", "marketer", "privacy", "viewer", "reports"] as const;
export type Role = (typeof ROLES)[number];
// What each role may do. The api and the collector (B167) both check it.
export const CAN = {
  read: ["owner", "marketer", "privacy", "viewer"],
  edit: ["owner", "marketer"],
  manage: ["owner"],
  erase: ["owner", "privacy"],
} as const satisfies Record<string, readonly Role[]>;

// A user's role in one workspace (D19). user_id is Better Auth's auth.user id. Who may see what is
// read from access below, never from here.
export const members = pgTable(
  "members",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    userId: text().notNull(),
    role: text({ enum: ROLES }).notNull(),
    approver: boolean().notNull().default(false),
    // When it ends by itself (B308). Null for never.
    until: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index().on(t.userId)],
);

export const groupMembers = pgTable(
  "group_members",
  {
    groupId: uuid()
      .notNull()
      .references(() => workspaceGroups.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    role: text({ enum: ROLES }).notNull(),
    approver: boolean().notNull().default(false),
    until: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index().on(t.userId)],
);

// B310: a role in a group for everyone in one of the company directory's groups.
export const groupDirectory = pgTable(
  "group_directory",
  {
    groupId: uuid()
      .notNull()
      .references(() => workspaceGroups.id, { onDelete: "cascade" }),
    // As the identity provider writes it, a name or an id.
    name: text().notNull(),
    role: text({ enum: ROLES }).notNull(),
    approver: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.name] })],
);

// The directory groups someone was in when they last signed in through the company, and until when
// that is believed, which is as long as that sign-in lasts.
export const directoryPeople = pgTable("directory_people", {
  userId: text().primaryKey(),
  groups: text().array().notNull(),
  until: timestamp({ withTimezone: true }).notNull(),
});

// D49: who may be in which workspace now, and as what: their own role there, else their group's.
// A group's owner is one whatever the workspace says.
// One that has ended isn't in it. Made by hand in 0053_groups and 0054_directory.
export const access = pgView("access", {
  workspaceId: uuid().notNull(),
  userId: text().notNull(),
  role: text({ enum: ROLES }).notNull(),
  approver: boolean().notNull(),
  until: timestamp({ withTimezone: true }),
  // The group it comes from, or null when it is their own.
  groupId: uuid(),
  // Given by the company's directory and not by a person here.
  byDirectory: boolean().notNull(),
}).existing();

// Acts as its user in one workspace, with that member's role.
export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    userId: text().notNull(),
    name: text().notNull(),
    hash: text().notNull(),
    last4: text().notNull(),
    // B326: sees the reports and nothing else, whatever its owner may do.
    reports: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex().on(t.hash), index().on(t.workspaceId)],
);

// The item hashes an approver saw (D23).
export const approvals = pgTable(
  "approvals",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    approver: text().notNull(),
    items: jsonb().$type<Record<string, string>>().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.workspaceId)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    actor: text().notNull(),
    action: text().notNull(),
    target: text(),
    at: timestamp({ withTimezone: true }).notNull(),
    detail: jsonb(),
  },
  (t) => [index().on(t.workspaceId, t.at)],
);

// A replay asked for in the console or by `olanva replay`, run by the worker (B36).
export const replays = pgTable(
  "replays",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    requestedBy: text().notNull(),
    destinations: jsonb().$type<string[]>().notNull(),
    // dead: dead deliveries. range: raw log events received in [from, to).
    mode: text({ enum: ["dead", "range"] }).notNull(),
    from: timestamp({ withTimezone: true }),
    to: timestamp({ withTimezone: true }),
    force: boolean().notNull().default(false),
    status: text({ enum: ["queued", "running", "done", "failed"] })
      .notNull()
      .default("queued"),
    report: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index().on(t.workspaceId, t.createdAt),
    index("replays_queued")
      .on(t.id)
      .where(sql`${t.status} = 'queued'`),
  ],
);

// B131: a threshold on a destination's dead deliveries or an event's volume.
export const alertRules = pgTable(
  "alert_rules",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    // drop, waste and goal watch the numbers, once a day (B334).
    kind: text({ enum: ["dead", "volume", "silence", "drop", "waste", "goal"] }).notNull(),
    destination: text(),
    // A silence rule's source, by name (B189).
    source: text(),
    event: text(),
    window: text().notNull(),
    threshold: integer().notNull(),
    direction: text({ enum: ["above", "below"] }).notNull(),
    emails: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    // A Slack or Discord webhook URL is a credential, so it is sealed like one (B124).
    slack: text(),
    slackHint: text(),
    // Which it is. Older rules have none, and are Slack's.
    chat: text({ enum: ["slack", "discord"] }),
    enabled: boolean().notNull().default(true),
    // What a waste rule's threshold is in, where a day begins, and when the numbers are next looked at.
    currency: text(),
    tz: text(),
    nextAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.workspaceId)],
);

// B333: what a business wants of each month. currency is what the amount was set in, for money.
export const goals = pgTable(
  "goals",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    measure: text({ enum: ["sales", "orders", "leads", "won", "order_cost", "lead_cost"] }).notNull(),
    amount: doublePrecision().notNull(),
    currency: text(),
    tz: text().notNull(),
    setBy: text().notNull(),
    setAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.measure] })],
);

// B254: a workspace's weekly summary: who gets it, and when. next_at is when the worker sends it.
export const summaries = pgTable("summaries", {
  workspaceId: uuid()
    .primaryKey()
    .references(() => workspaces.id),
  emails: text()
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  // Sealed, as an alert's is.
  webhook: text(),
  webhookHint: text(),
  chat: text({ enum: ["slack", "discord"] }),
  // 1 is Monday.
  day: integer().notNull(),
  hour: integer().notNull(),
  tz: text().notNull(),
  nextAt: timestamp({ withTimezone: true }).notNull(),
  // Someone asked for one now.
  asked: boolean().notNull().default(false),
  lastSentAt: timestamp({ withTimezone: true }),
  // How each way it went last time, such as { "chat": "sent" }.
  lastResult: jsonb().$type<Record<string, string>>(),
});

export const alerts = pgTable(
  "alerts",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    ruleId: uuid()
      .notNull()
      .references(() => alertRules.id, { onDelete: "cascade" }),
    openedAt: timestamp({ withTimezone: true }).notNull(),
    closedAt: timestamp({ withTimezone: true }),
    value: integer().notNull(),
    message: text().notNull(),
    // What it told of, so another of the same kind is told too (B334).
    about: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    notified: jsonb(),
  },
  (t) => [
    index().on(t.workspaceId, t.openedAt),
    uniqueIndex("alerts_one_open")
      .on(t.ruleId)
      .where(sql`${t.closedAt} is null`),
  ],
);

// What a browser part reported, waiting to be matched to its delivery (B30).
// B133: a host a destination's browser part uses that a site's CSP blocked, once per
// destination, host and directive.
export const cspReports = pgTable(
  "csp_reports",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    destination: text().notNull(),
    host: text().notNull(),
    directive: text().notNull(),
    count: integer().notNull().default(1),
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.destination, t.host, t.directive] })],
);

// B63: tracking plan violations, counted per event, rule and day, with the latest payload.
export const violations = pgTable(
  "violations",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    event: text().notNull(),
    rule: text().notNull(),
    day: date({ mode: "string" }).notNull(),
    action: text({ enum: ["flag", "block"] }).notNull(),
    message: text().notNull(),
    count: integer().notNull().default(1),
    // The latest breaking event, personal fields left out.
    sample: jsonb().notNull(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.event, t.rule, t.day] })],
);

export const receipts = pgTable(
  "receipts",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    eventId: text().notNull(),
    destination: text().notNull(),
    outcome: text({ enum: ["fired", "failed"] }).notNull(),
    error: text(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.workspaceId, t.eventId)],
);

// D26: when each item first ticked and when it was last seen true.
export const checklist = pgTable(
  "checklist",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    item: text().notNull(),
    satisfiedAt: timestamp({ withTimezone: true }),
    lastSeenAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.item] })],
);

// B172: a link to the install page, usable without an account for 7 days.
export const installLinks = pgTable(
  "install_links",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    hash: text().notNull(),
    platform: text(),
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex().on(t.hash)],
);

// B322: what happened on a day, in someone's words, to read the numbers by.
export const notes = pgTable(
  "notes",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    day: date({ mode: "string" }).notNull(),
    text: text().notNull(),
    by: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index().on(t.workspaceId, t.day)],
);

// B323: a link that shows a workspace's Performance to someone with no account. Found by its hash, and
// sealed beside it so it can be copied again.
export const shares = pgTable(
  "shares",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    hash: text().notNull(),
    sealed: text().notNull(),
    // Whether what the ads cost is shown.
    spend: boolean().notNull(),
    // The one site that may show it inside a page of its own, as an origin (B337).
    site: text(),
    until: timestamp({ withTimezone: true }),
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    seenAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex().on(t.hash), index().on(t.workspaceId)],
);

// B331: a page the business sends people to. site and path are as a visit names them.
export const landingPages = pgTable(
  "landing_pages",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    url: text().notNull(),
    site: text().notNull(),
    path: text().notNull(),
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex().on(t.workspaceId, t.site, t.path)],
);

// B339: what someone here said of a lead, by the event that made it one. It waits until send_at to be
// told on, as an ad tool can't be made to forget. sent is the event that told.
export const leadMarks = pgTable(
  "lead_marks",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    eventId: text().notNull(),
    person: text().notNull(),
    status: text({ enum: ["new", "good", "bad", "won"] }).notNull(),
    value: doublePrecision(),
    currency: text(),
    by: text().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
    sendAt: timestamp({ withTimezone: true }),
    sent: text(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.eventId] }),
    index().on(t.sendAt),
    index().on(t.workspaceId, t.person),
  ],
);
// An event someone here took back. It counts for nothing in the numbers, and whoever was told keeps it.
export const withdrawnEvents = pgTable(
  "withdrawn_events",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    eventId: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.eventId] })],
);

// B338: a filter someone named, to pick again. For everyone in the workspace.
export const savedFilters = pgTable(
  "saved_filters",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    only: jsonb().$type<Record<string, string>>().notNull(),
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex().on(t.workspaceId, t.name)],
);

// B325: a short link the collector sends on. base is the address it was made on, as it may be in print.
export const shortLinks = pgTable(
  "short_links",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    code: text().notNull(),
    base: text().notNull(),
    name: text().notNull(),
    to: text().notNull(),
    // The other page, while the link is testing the two (B335).
    other: text(),
    createdBy: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex().on(t.code), index().on(t.workspaceId)],
);
// B335: two pages behind a short link. kept is the one everyone gets since it ended.
export const pageTests = pgTable(
  "page_tests",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    linkId: uuid()
      .notNull()
      .references(() => shortLinks.id, { onDelete: "cascade" }),
    name: text().notNull(),
    a: text().notNull(),
    b: text().notNull(),
    side: text({ enum: ["shop", "leads"] }).notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    endedAt: timestamp({ withTimezone: true }),
    kept: text({ enum: ["a", "b"] }),
    createdBy: text().notNull(),
  },
  (t) => [index().on(t.workspaceId), index().on(t.linkId)],
);
export const shortLinkDays = pgTable(
  "short_link_days",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    linkId: uuid()
      .notNull()
      .references(() => shortLinks.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    clicks: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.day] }), index().on(t.workspaceId)],
);

// B163, B167: a link that opens test on URL or the tagger on the live site, once, for 10 minutes.
// The link's token is swapped for a session secret on first use. Both are stored hashed.
export const taggerSessions = pgTable(
  "tagger_sessions",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    userId: text().notNull(),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id),
    origin: text().notNull(),
    mode: text({ enum: ["test", "tag"] }).notNull(),
    // The event being set up (B261), chosen in the console.
    event: text(),
    tokenHash: text().notNull(),
    secretHash: text(),
    // Where the tagger hands a picked rule back to, signed in.
    consoleUrl: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex().on(t.tokenHash), uniqueIndex().on(t.secretHash)],
);

// D13: profiles are the connected parts of the identifier graph. An absorbed profile points at
// the one it merged into, always directly (B74).
export const profiles = pgTable(
  "profiles",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    // Creation order, which decides the older profile even within one batch.
    seq: bigserial({ mode: "number" }).notNull(),
    mergedInto: uuid(),
    // Bumped on any identifier, trait or merge, for the warehouse's profiles table (B104).
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.workspaceId, t.mergedInto), index().on(t.workspaceId, t.updatedAt)],
);

// Each identifier belongs to one live profile. Values are normalised (email lowercased, phone E.164).
export const identifiers = pgTable(
  "identifiers",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    type: text().notNull(),
    value: text().notNull(),
    profileId: uuid().notNull(),
    firstSeen: timestamp({ withTimezone: true }).notNull(),
    lastSeen: timestamp({ withTimezone: true }).notNull(),
    // The event that first carried it here, so people can see why it is theirs (B278).
    eventId: text(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.type, t.value] }), index().on(t.workspaceId, t.profileId)],
);

// B279: two profiles someone said are different people, the lower id first. Nothing joins them but a person.
export const keptApart = pgTable(
  "kept_apart",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    a: uuid().notNull(),
    b: uuid().notNull(),
    by: text().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.a, t.b] })],
);

// B72: links refused by a limit, once per pair, with how often they came back.
export const refusedLinks = pgTable(
  "refused_links",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    aType: text().notNull(),
    aValue: text().notNull(),
    bType: text().notNull(),
    bValue: text().notNull(),
    reason: text().notNull(),
    firstEventId: text().notNull(),
    count: integer().notNull().default(1),
    lastSeenAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.aType, t.aValue, t.bType, t.bValue] })],
);

// B75: one value per trait, with the source and event time that set it.
export const traits = pgTable(
  "traits",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    profileId: uuid().notNull(),
    name: text().notNull(),
    value: jsonb().notNull(),
    source: text().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.profileId, t.name] })],
);

// B57, D31: the latest explicit choice per purpose, granted or denied.
export const profileConsent = pgTable(
  "profile_consent",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    profileId: uuid().notNull(),
    purpose: text().notNull(),
    granted: boolean().notNull(),
    source: text().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.profileId, t.purpose] })],
);

// D27: the last click id of each type, for conversions that come later (B185).
export const profileClickIds = pgTable(
  "profile_click_ids",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    profileId: uuid().notNull(),
    type: text().notNull(),
    value: text().notNull(),
    capturedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.profileId, t.type] })],
);

// Each visit to the site and how it came (D38), written as its events are routed, so charts read
// these and not every event. person is a profile, or the browser of someone who allowed no id.
export const visits = pgTable(
  "visits",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    person: text().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
    until: timestamp({ withTimezone: true }).notNull(),
    source: text(),
    medium: text(),
    campaign: text(),
    click: text(),
    host: text(),
    // Which ad and which words, as the link says (utm_content and utm_term).
    content: text(),
    term: text(),
    // The page it began on and the last one seen, by path, and how many were opened (B316).
    page: text(),
    exit: text(),
    pages: integer().notNull().default(0),
    // Which of the business's own sites it began on, and which it was last on (B329).
    site: text(),
    exitSite: text(),
    // The test whose link they came by and the page it gave them, as code.a (B335).
    test: text(),
    // phone, tablet or computer, and a country as two letters (B317).
    device: text(),
    country: text(),
    // For the next event to know where this one stands (packages/insights/src/visits.ts).
    landed: boolean().notNull(),
    said: boolean().notNull(),
    held: text(),
  },
  (t) => [index().on(t.workspaceId, t.person, t.until), index().on(t.workspaceId, t.until), index().on(t.until)],
);

// D25: per profile, event and UTC day, a count and a value sum. dims holds promoted properties (step 10).
export const rollups = pgTable(
  "rollups",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    profileId: uuid().notNull(),
    event: text().notNull(),
    day: date().notNull(),
    dims: text().notNull().default(""),
    // What value_sum is in, as it was paid (D39). Empty when neither the event nor its source says.
    currency: text().notNull().default(""),
    count: integer().notNull(),
    valueSum: doublePrecision().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.profileId, t.event, t.day, t.dims, t.currency] }),
    index().on(t.workspaceId, t.event, t.day),
  ],
);

// D12: one key per identifier, for its raw log lines' personal fields. Deleted on erasure.
// hash is idHash(type, value), so the table holds no identifier in the clear.
export const identifierKeys = pgTable(
  "identifier_keys",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    hash: text().notNull(),
    id: uuid().notNull().defaultRandom().unique(),
    key: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.hash] })],
);

// B90: an erased person's identifiers, hashed. Events carrying any of them are dropped (B91).
export const suppressions = pgTable(
  "suppressions",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    hash: text().notNull(),
    type: text().notNull(),
    requestId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.hash] })],
);

// Erasure and access export requests, run by the worker (B90, B92, B94). value is cleared once
// an erasure is done, so the request keeps no identifier in the clear.
export type PrivacyReport = {
  error?: string;
  profile?: string | null;
  // Every profile an erased person had, or how many an export holds.
  profiles?: string[] | number;
  identifiers?: number;
  keysDeleted?: number;
  destinations?: { destination: string; title: string; status: string; message?: string }[];
  events?: number;
  sends?: number;
};
export const privacyRequests = pgTable(
  "privacy_requests",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    kind: text({ enum: ["erase", "export"] }).notNull(),
    type: text().notNull(),
    value: text(),
    actor: text().notNull(),
    status: text({ enum: ["queued", "running", "done", "failed"] })
      .notNull()
      .default("queued"),
    report: jsonb().$type<PrivacyReport>(),
    // An export's file, removed once fetched.
    file: jsonb(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.status)],
);

// D34: a warehouse destination's loading. Its tables start from `since`, the hour it was first
// seen. Raw log hours up to scanned_through are listed into warehouse_files.
export const warehouseState = pgTable(
  "warehouse_state",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    destination: text().notNull(),
    since: timestamp({ withTimezone: true }).notNull(),
    scannedThrough: timestamp({ withTimezone: true }),
    // Profiles changed after this are written next.
    profilesAt: timestamp({ withTimezone: true }),
    leaseUntil: timestamp({ withTimezone: true }),
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.destination] })],
);

// One raw log object per warehouse, loaded once unless asked again (B102, B106).
export const warehouseFiles = pgTable(
  "warehouse_files",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    destination: text().notNull(),
    key: text().notNull(),
    hour: timestamp({ withTimezone: true }).notNull(),
    status: text({ enum: ["queued", "done", "failed"] }).notNull(),
    rows: integer(),
    report: jsonb(),
    attempts: integer().notNull().default(0),
    nextAt: timestamp({ withTimezone: true }).notNull(),
    error: text(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.destination, t.key] }), index().on(t.status, t.nextAt)],
);

// D25: each audience's last evaluation. Its rule lives in config.
export const audienceState = pgTable(
  "audience_state",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    audience: text().notNull(),
    evaluatedAt: timestamp({ withTimezone: true }),
    size: integer().notNull().default(0),
    leaseUntil: timestamp({ withTimezone: true }),
    lastError: text(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.audience] })],
);

// D25: who is in an audience. A member who leaves keeps the row with left_at until they join again.
export const audienceMembers = pgTable(
  "audience_members",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    audience: text().notNull(),
    profileId: uuid().notNull(),
    joinedAt: timestamp({ withTimezone: true }).notNull(),
    leftAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.audience, t.profileId] }), index().on(t.workspaceId, t.profileId)],
);

// D25, B115: an audience at one destination, with the vendor's list and what it last reported.
export const audienceSyncs = pgTable(
  "audience_syncs",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    audience: text().notNull(),
    destination: text().notNull(),
    listId: text(),
    lastSyncAt: timestamp({ withTimezone: true }),
    reconciledAt: timestamp({ withTimezone: true }),
    vendorStatus: jsonb().$type<{ status: string; size?: string; matchRate?: string; detail?: unknown; at: string }>(),
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true }),
    leaseUntil: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.audience, t.destination] })],
);

// D25: the hashes a vendor holds for each member, so a removal works after an erasure (B116).
export const audienceSent = pgTable(
  "audience_sent",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    audience: text().notNull(),
    destination: text().notNull(),
    profileId: uuid().notNull(),
    keys: jsonb().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.audience, t.destination, t.profileId] })],
);

// B113: each trait query's last run.
export const traitQueryState = pgTable(
  "trait_query_state",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    query: text().notNull(),
    lastRunAt: timestamp({ withTimezone: true }),
    rows: integer(),
    matched: integer(),
    lastError: text(),
    leaseUntil: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.query] })],
);

// D30, D40: a plugin an instance admin added, pinned by version and hash. For the whole
// instance, so it has no workspace and no row policy. modules is the manifest it declares,
// shown before it is added (B201).
export const plugins = pgTable("plugins", {
  package: text().primaryKey(),
  // A packed plugin, or a tool file with no code (D40). Both are kept in plugin_files.
  kind: text({ enum: ["file", "tool"] })
    .notNull()
    .default("file"),
  version: text().notNull(),
  integrity: text().notNull(),
  modules: jsonb().notNull(),
  // What an admin turned on for this very version, of what it asks for (D42).
  allowed: jsonb().$type<("send" | "bring" | "personal" | "script")[]>().notNull().default([]),
  // Off, and none of it runs, though everything about it is kept (B290).
  enabled: boolean().notNull().default(true),
  // The link it was added from, when it was.
  link: text(),
  // A newer version found where its updates are, waiting for an admin (B289).
  newer: jsonb().$type<{ version: string; url: string; integrity: string } | null>(),
  checkedAt: timestamp({ withTimezone: true }),
  // The last time its code was stopped for running too long or using too much.
  trouble: jsonb().$type<{ reason: string; at: string } | null>(),
  // The ids of the workspaces that may use it, or null for every one (B245).
  workspaces: jsonb().$type<string[]>(),
  // Why the plugin index blocks this version, kept so every process stops it (B240).
  blocked: text(),
  installedBy: text().notNull(),
  installedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
// The file itself, apart from plugins as every process reads those every few seconds.
export const pluginFiles = pgTable("plugin_files", {
  package: text()
    .primaryKey()
    .references(() => plugins.package, { onDelete: "cascade" }),
  body: bytea().notNull(),
});
// The versions a plugin had before, whole, so an admin can go back to one (B290). The last three.
export const pluginVersions = pgTable(
  "plugin_versions",
  {
    package: text()
      .notNull()
      .references(() => plugins.package, { onDelete: "cascade" }),
    integrity: text().notNull(),
    version: text().notNull(),
    modules: jsonb().notNull(),
    allowed: jsonb().$type<("send" | "bring" | "personal" | "script")[]>().notNull(),
    link: text(),
    body: bytea().notNull(),
    installedBy: text().notNull(),
    installedAt: timestamp({ withTimezone: true }).notNull(),
    replacedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.package, t.integrity] })],
);

// B297: wrong tries to sign in, by hashed address and account.
export const signInTries = pgTable(
  "sign_in_tries",
  { key: text().primaryKey(), count: integer().notNull(), startedAt: timestamp({ withTimezone: true }).notNull() },
  (t) => [index().on(t.startedAt)],
);

// B300: what was done to the install itself and to who may use it. For the whole instance, so no
// workspace and no row policy. A workspace's own changes are in its audit log.
export const securityLog = pgTable(
  "security_log",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    at: timestamp({ withTimezone: true }).notNull(),
    // Who did it, by email. Null when nobody was signed in, as at a wrong password.
    actor: text(),
    action: text().notNull(),
    target: text(),
    ip: text(),
    detail: jsonb(),
  },
  (t) => [index().on(t.at)],
);

// B314: where the logs are sent as they are written. One row at most. The cursors are the last entry
// of each log that was taken there, so nothing is lost while it can't be reached.
export const logStream = pgTable("log_stream", {
  id: integer().primaryKey().default(1),
  url: text().notNull(),
  header: text(),
  // The header's value, sealed with OLANVA_SECRET_KEY.
  secret: text(),
  securityId: bigint({ mode: "number" }).notNull(),
  auditId: bigint({ mode: "number" }).notNull(),
  lastSentAt: timestamp({ withTimezone: true }),
  lastError: text(),
  tries: integer().notNull().default(0),
  nextAt: timestamp({ withTimezone: true }).notNull(),
  leasedUntil: timestamp({ withTimezone: true }),
});

// What an admin decides for the whole install, one row a setting.
export const instanceSettings = pgTable("instance_settings", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedBy: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull(),
});
