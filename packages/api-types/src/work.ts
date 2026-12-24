// What a team works with: accounts, links, alerts, tools.
export type DraftPreview = {
  destinations: {
    name: string;
    module: string;
    issues: number;
    events: { eventId: string; event: string; published: PreviewSide; draft: PreviewSide }[];
  }[];
};

export type Attention =
  | { kind: "alert"; message: string; at: string }
  | { kind: "source"; id: string; name: string; title: string; costs: boolean; error: string }
  | { kind: "failed"; destination: string; title: string; events: number }
  | { kind: "warehouse"; destination: string; title: string; error: string }
  | { kind: "audience"; audience: string; title: string; error: string }
  | { kind: "site"; id: string; name: string; origin: string }
  | { kind: "costs"; platform: string; day: string }
  // In bytes, and only for an instance admin.
  | { kind: "disk"; free: number; size: number; slots?: number }
  // Its key ends by itself on this day. Where to renew it: a source by its id, or a destination by its name.
  | { kind: "expiring"; title: string; day: string; days: number; source?: string; destination?: string };

export type Share = {
  id: string;
  name: string;
  url: string;
  spend: boolean;
  site: string | null;
  until: string | null;
  createdBy: string;
  seenAt: string | null;
  over: boolean;
};

export type KnownEvent = {
  name: string;
  count: number;
  lastSeenAt: string | null;
  planned: boolean;
  codeless: boolean;
  standard: boolean;
  sources: string[];
};

// values: the few a trait has, when it has only a few.
export type KnownTrait = { name: string; people: number; values: string[] | null };

export type LogStream = {
  url: string;
  header: string | null;
  lastSentAt: string | null;
  lastError: string | null;
  waiting: number;
};

export type SavedFilter = { id: string; name: string; only: Only };

export type ShortLink = {
  id: string;
  url: string;
  name: string;
  to: string;
  createdAt: string;
  clicks: number;
  recent: number;
};

export type WeeklySummary = {
  summary: SummarySettings | null;
  preview: { workspace: string; period: string; sections: SummarySection[] };
};

// D39: what the workspace reports in, what else it is paid in, and what each source charges in.
export type Money = {
  currency: string | null;
  // Chosen by its people, or only the one paid in most.
  chosen: boolean;
  // What is left of 100 once the goods are paid for, when they said (B348).
  margin: number | null;
  ratesOf: string | null;
  used: {
    currency: string;
    orders: number;
    ads: boolean;
    bank: number | null;
    now: number | null;
    own: { since: string | null; worth: number; in: string }[];
  }[];
  // silent: orders that came with an amount and no currency.
  sources: {
    id: string;
    name: string;
    type: "browser" | "server" | "connector";
    module: string | null;
    currency: string | null;
    silent: number;
  }[];
  audiences: string[];
};

export type Reach = {
  days: number;
  events: { name: string; count: number; lastSeenAt: string }[];
  cells: ReachCell[];
  batches: { destination: string; through: string | null; error: string | null }[];
};

// What the sign-in page offers. first: nobody has an account yet (B384).
export type SignInWays = { password: boolean; company: string | null; first: boolean };

export type Account = {
  id: string;
  email: string;
  name: string;
  admin: boolean;
  enabled: boolean;
  twoStep: boolean;
  password: boolean;
  company: boolean;
  lastSeenAt: string | null;
  sessions: number;
  workspaces: { id: string; name: string; role: string }[];
};

export type LogEntry = {
  id: number;
  at: string;
  actor: string | null;
  action: string;
  target: string | null;
  ip: string | null;
  detail: Record<string, unknown> | null;
};

export type WarehouseHealth = {
  newestHour: string | null;
  waiting: number;
  failed: number;
  loaded: { events: number; erased: number; blocked: number; noConsent: number };
  lastError: string | null;
};

export type TestResult = {
  ok: boolean;
  results: {
    from: string;
    event: string;
    eventId: string;
    payload: unknown;
    ok: boolean;
    response?: unknown;
    error?: { message: string };
  }[];
  skipped: { from: string; event: string; reason: string }[];
};

export type SiteCheck = { origins: { origin: string; loads: boolean; tag: boolean; forward: boolean }[] };

// B263: what came in, and how much of it reached each destination.
export type ReachCell = {
  event: string;
  destination: string;
  sent: number;
  failed: number;
  waiting: number;
  unsure: number;
  held: { purposes: string[] | null; why: string; n: number }[];
  problem: { eventId: string; message: string | null; fix: string | null; at: string } | null;
};

export type SummarySection = {
  side: string;
  title: string | null;
  headline: string | null;
  figures: { label: string; value: string; moved: string | null }[];
  notes: string[];
  days: { day: string; value: number }[];
};

export type SummarySettings = {
  emails: string[];
  webhookHint: string | null;
  chat: "slack" | "discord" | null;
  day: number;
  hour: number;
  tz: string;
  nextAt: string;
  asked: boolean;
  lastSentAt: string | null;
  lastResult: Record<string, string> | null;
};

export type Only = Partial<Record<Fact, string>>;

// B318: the facts of a visit a report can be narrowed to.
export type Fact = "channel" | "campaign" | "content" | "term" | "site" | "page" | "country" | "device" | "host";

export type PreviewSide = { skip: string } | { payload: unknown; issues: { field: string; message: string }[] } | null;
