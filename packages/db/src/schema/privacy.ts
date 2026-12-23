// Erasing, exporting, and who may not come back.
import { index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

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
