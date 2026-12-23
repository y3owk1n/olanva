// Who each person is, and what is known of them.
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
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.js";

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
