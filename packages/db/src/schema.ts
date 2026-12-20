import { bigserial, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

// Every table carries workspace_id from the start (D22).

export const workspaces = pgTable("workspaces", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const sources = pgTable("sources", {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: uuid().notNull().references(() => workspaces.id),
  name: text().notNull(),
  type: text({ enum: ["browser", "server"] }).notNull(),
  writeKey: text().notNull().unique(),
  // sha256 of the server secret, never the secret itself (B14).
  secretHash: text(),
  origins: text().array().notNull().default([]),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const ingestQueue = pgTable(
  "ingest_queue",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid().notNull().references(() => workspaces.id),
    sourceId: uuid().notNull().references(() => sources.id),
    eventId: text().notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
    body: jsonb().notNull(),
    lockedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.workspaceId, t.receivedAt)],
);

// Raw log lines waiting to be written to the bucket. Filled in the same
// transaction as the queue, so an accepted event always reaches the log.
export const rawOutbox = pgTable(
  "raw_outbox",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    workspaceId: uuid().notNull().references(() => workspaces.id),
    sourceId: uuid().notNull().references(() => sources.id),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
    line: jsonb().notNull(),
  },
  (t) => [index().on(t.receivedAt)],
);
