// What a team keeps beside its numbers: goals, alerts, notes, links.
import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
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
