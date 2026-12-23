// Workspaces, and who may do what in them.
import {
  bigserial,
  boolean,
  date,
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
