// What events come from, and how each is doing.
import {
  bigint,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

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

// B382: what each ad in those campaigns cost each day, for a platform that says. ad_costs is what is added up.
export const adSplits = pgTable(
  "ad_splits",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    day: date().notNull(),
    platform: text().notNull(),
    campaignId: text().notNull(),
    // An ad set or an ad group.
    groupId: text().notNull(),
    group: text().notNull(),
    adId: text().notNull(),
    ad: text().notNull(),
    spend: doublePrecision().notNull(),
    currency: text().notNull(),
    clicks: bigint({ mode: "number" }).notNull().default(0),
    impressions: bigint({ mode: "number" }).notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.day, t.groupId, t.adId] }),
    index().on(t.workspaceId, t.platform, t.campaignId, t.day),
    index().on(t.workspaceId, t.adId),
  ],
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
