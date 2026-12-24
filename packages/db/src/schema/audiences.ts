// Who is in what audience, and what a warehouse has.
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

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
    // What the files no longer in warehouse_files came to.
    earlier: jsonb().$type<{ loaded: number; erased: number; blocked: number; noConsent: number }>(),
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
