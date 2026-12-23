// What is one for the whole install: plugins, sign-ins and settings.
import {
  bigint,
  bigserial,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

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
    detail: jsonb().$type<Record<string, unknown>>(),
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
