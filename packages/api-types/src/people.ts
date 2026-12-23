// People, leads, and who is who.
export type MatchPair = { currency: string | null; a?: Matched; b?: Matched };

export type Tie = PersonId & {
  at: string;
  by: { eventId: string; type: string; name: string | null; source: string } | null;
};

export type Matching = {
  known: number;
  visitors: number;
  emails: number;
  phones: number;
  accounts: number;
  browsers: number;
  several: number;
  apart: number;
  currency: string | null;
  more: number;
  alike: Alike[];
};

export type Leads = {
  codes: boolean;
  counts: Record<LeadStatus, number>;
  leads: Lead[];
  more: boolean;
  shown: number;
  currency: string | null;
  days: number;
  from: string;
  to: string;
};

export type Lead = {
  eventId: string;
  at: string;
  person: { id: string; name: string | null; email: string | null; phone: string | null; userId: string | null } | null;
  status: LeadStatus;
  crm: boolean;
  value: number | null;
  currency: string | null;
  by: string | null;
  sendAt: string | null;
  told: boolean;
  came: { channel: string; campaign: string | null; site: string | null; page: string | null } | null;
  said: [string, string][];
};

export type LeadStatus = "new" | "good" | "bad" | "won";

export type Alike = { why: MatchWhy; a: Matched; b: Matched };

export type MatchWhy = { kind: "email" | "phone" | "id" | "name" | "browser"; value: string };

export type Matched = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  userId: string | null;
  emails: string[];
  browsers: number;
  spent: number;
  orders: number;
  lastSeenAt: string | null;
};

export type PersonId = { type: string; value: string };
