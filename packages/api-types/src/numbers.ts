// The reports, and what is brought in for them.
import type { Side, Spend, Totals } from "@olanva/insights/words";
import type { Only } from "./work.js";

export type Performance = {
  since: string | null;
  days: number;
  // The first and last day shown, and what it is filtered by (B318, B319).
  from: string;
  to: string;
  only: Only | null;
  // How many sites the business has (B329).
  sites: number;
  // The time before is the one just before, or last year's same days when there are any (B336).
  against: "year" | null;
  year: boolean;
  kind: Side;
  // The sides the workspace sells by, and one it gets events for but does not show (B251).
  views: Side[];
  also: Side | null;
  conversion: string;
  currency: string | null;
  // Whether its people chose the currency (D39).
  chosen: boolean;
  // What was paid in each currency and its worth in the one above, null with no rate known.
  paid: { currency: string; orders: number; amount: number; value: number | null }[];
  // Orders that came with no currency, and with no amount.
  bare: number;
  blank: number;
  // Given back on these days, and off the sales (B269).
  refunds: { count: number; amount: number };
  totals: Totals;
  previous: Totals | null;
  series: ({ day: string; previous: Totals | null } & Totals)[];
  channels: ({ channel: string } & Brought)[];
  campaigns: ({ campaign: string; channel: string } & Brought)[];
  products: { id: string; name: string | null; units: number; sales: number }[];
  spend: Spend | null;
  // What the business keeps of each 100 sold, when it said, and whether what every sale cost is known (B348).
  profit: { margin: number | null; known: boolean };
};

export type Journeys = {
  days: number;
  kind: Side;
  views: Side[];
  steps: string[];
  // How many got to each step or past it. The first is everyone who came.
  reached: number[];
  channels: { channel: string; reached: number[] }[];
  took: { visit: number; people: number; days: number | null }[];
  // The usual days from each step to the next.
  pace: (number | null)[];
};

// B252
export type Colleague = { id: string; name: string | null; email: string | null; lastSeenAt: string | null };
export type Company = {
  key: string;
  name: string;
  domain: string | null;
  // Everyone known there. people has the 5 here most lately, and /companies/people the 50.
  known: number;
  people: Colleague[];
  visits: number;
  days: number[];
  lastSeenAt: string | null;
  pages: string[];
  stage: "won" | "qualified" | "lead" | null;
  value: number;
  currency: string | null;
};

// found: how many there are, and stages how many of those got that far. total: how many are at the stage asked for,
// of which companies has the ones here most lately.
export type Companies = {
  days: number;
  found: number;
  stages: Record<NonNullable<Company["stage"]>, number>;
  total: number;
  companies: Company[];
};

export type Visit = {
  at: string;
  until: string;
  channel: string | null;
  campaign: string | null;
  source: string;
  place: string | null;
  did: Did[];
};

export type Broken = {
  name: string | null;
  // What an ad's id is called (B382).
  title?: string;
  note: string | null;
  visitors: number;
  visits: number;
  quick: number;
  orders: number;
  won: number;
  sales: number;
};

// B382: the ads of one campaign.
export type EachAds = {
  currency: string | null;
  ads: {
    id: string;
    ad: string;
    groupId: string;
    group: string;
    spend: number;
    clicks: number;
    orders: number;
    won: number;
    sales: number;
  }[];
  // What the campaign cost that no ad of it accounts for.
  rest: number;
  // What it brought by links that don't say which ad.
  untold: { orders: number; won: number; sales: number };
};

export type Returning = {
  currency: string | null;
  first: Bought;
  again: Bought;
  unknown: Bought;
  within: { days: number; of: number; came: number }[];
  typical: number | null;
};

// B347
export type Heard = {
  currency: string | null;
  of: number;
  answered: number;
  more: number;
  rows: { answer: string; people: number; sales: number; clicks: { channel: string; people: number }[] }[];
};

// B351
export type Worth = {
  currency: string | null;
  within: number | null;
  buyers: number;
  rows: { channel: string; buyers: number; first: number; later: number }[];
};

// B327
export type Hour = { day: number; hour: number; visits: number; orders: number; sales: number };

export type Landing = {
  days: number;
  from: string;
  to: string;
  kind: Side;
  views: Side[];
  currency: string | null;
  pages: LandingPage[];
  ideas: { url: string; site: string; path: string; visitors: number }[];
};

// B322
export type Note = { id: string; day: string; text: string; by: string };

// B321
export type Here = {
  people: number;
  pages: { name: string | null; people: number }[];
  channels: { name: string | null; people: number }[];
  countries: { name: string | null; people: number }[];
};

export type PageTest = {
  id: string;
  name: string;
  url: string;
  side: Side;
  startedAt: string;
  endedAt: string | null;
  kept: "a" | "b" | null;
  state: "early" | "close" | "a" | "b";
  chance: number | null;
  currency: string | null;
  a: TestArm;
  b: TestArm;
};

export type CostPreview = {
  header: string[];
  columns: Partial<Record<CostRole, string>>;
  needs: ("campaign" | "cost" | "period" | "currency" | "dates")[];
  ask: string | null;
  currency: string | null;
  said: boolean;
  total: Amount[];
  campaigns: { campaign: string; amount: number; clicks: number; currency: string }[];
  campaignCount: number;
  series: { day: string; amount: number }[];
  unrated: string[];
  skipped: { line: number; why: string }[];
  skippedCount: number;
  covered: number;
};

export type AdCosts = {
  currency: string | null;
  platforms: CostPlatform[];
  added: {
    source: string;
    platform: string;
    id: string;
    campaign: string;
    currency: string;
    amount: number;
    from: string;
    to: string;
  }[];
};

export type LandingChecked = { loads: boolean; tag: boolean; forward: boolean };

export type ImportPreview = {
  // A date that reads two ways.
  ask: string | null;
  columns: string[];
  total: number;
  blocked: number;
  value: number;
  currency: string | null;
  unrated: string[];
  from: string | null;
  to: string | null;
  match: { known: number; clicked: number; clicks: Record<string, number> };
  tools: { destination: string; title: string; going: number; tooOld: number; needs: string[] }[];
  rows: { line: number; event: Record<string, any> | null; issues: { column?: string; message: string }[] }[];
};

export type ImportDone = {
  imported: number;
  skipped: number;
  problems: { line: number; issues: { column?: string; message: string }[] }[];
};

export type Offline = {
  days: number;
  sales: number;
  known: number;
  clicked: number;
  currency: string | null;
  value: number;
  unrated: { currency: string | null; amount: number }[];
  places: { place: string; n: number }[];
  tools: { destination: string; title: string; sent: number; failed: number; waiting: number; held: number }[];
  files: {
    id: string;
    file: string | null;
    event: string | null;
    actor: string;
    rows: number;
    // Cut off partway, and not brought in whole since.
    stopped: boolean;
    imported: number;
    skipped: number;
    createdAt: string;
  }[];
};

export type CostPlatform = {
  platform: string;
  module: string | null;
  accounts: { id: string; name: string; readAt: string | null; error: string | null }[];
  spend: number;
  unrated: Amount[];
  added: string | null;
};

export type Amount = { currency: string; amount: number };

export type CostRole = "campaign" | "cost" | "day" | "until" | "id" | "currency" | "clicks" | "impressions";

export type TestArm = { url: string; visitors: number; did: number; sales: number };

export type LandingPage = {
  id: string;
  name: string;
  url: string;
  site: string;
  path: string;
  covered: boolean;
  seenAt: string | null;
  visitors: number;
  visits: number;
  quick: number;
  orders: number;
  won: number;
  sales: number;
  spend: number | null;
  campaigns: Bringer[];
};

// B331
export type Bringer = {
  campaign: string;
  platform: string | null;
  visitors: number;
  orders: number;
  won: number;
  sales: number;
  spend: number | null;
  pages: number;
  costs: boolean;
};

// B324
export type Bought = { people: number; orders: number; sales: number };

// B249: one person's visits, newest first.
export type Did = {
  eventId: string;
  at: string;
  type: string;
  name: string | null;
  products: { id: string; name: string | null }[];
  value: number | null;
  currency: string | null;
  page: string | null;
};

export type Brought = { visitors: number; orders: number; qualified: number; won: number; sales: number };
