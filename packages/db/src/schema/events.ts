// What came in, and where it went.
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sources } from "./sources.js";
import { workspaces } from "./workspaces.js";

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
    // What reports ask of an event, worked out by Postgres from the body as it is written, so a report never
    // opens the body and the two can't disagree (D74). When it happened, what was paid and in which currency
    // by its own word, and what the goods cost.
    happened: timestamp({ withTimezone: true }).generatedAlwaysAs(sql`ol_happened(body, received_at)`),
    paid: numeric().generatedAlwaysAs(sql`ol_paid(body->'properties')`),
    paidIn: text().generatedAlwaysAs(sql`ol_paid_in(body->'properties')`),
    cost: numeric().generatedAlwaysAs(sql`ol_cost(body->'properties')`),
  },
  (t) => [
    uniqueIndex().on(t.workspaceId, t.sourceId, t.eventId),
    index().on(t.workspaceId, t.profileId),
    index().on(t.workspaceId, t.eventId),
    index().on(t.workspaceId, t.anonymousId),
    index().on(t.workspaceId, t.userId),
    // One event's over some days, as every chart reads. Its migration adds the facts above to it (INCLUDE,
    // which Drizzle can't say), so a chart needs nothing but this index.
    index()
      .on(t.workspaceId, t.name, t.receivedAt)
      .where(sql`${t.name} is not null`),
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
    // When the newest event that named each value came, and its row, so an older one tried again never
    // puts an old value back.
    said: jsonb().$type<Record<string, [at: number, row: number]>>().notNull().default({}),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.destination, t.key] })],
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
    // The last raw log file done with, and when it last got anywhere, so another worker can go on from there.
    reached: text(),
    workedAt: timestamp({ withTimezone: true }),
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
