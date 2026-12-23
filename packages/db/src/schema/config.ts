// The draft, what is published, and the accounts it uses.
import {
  bigserial,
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
