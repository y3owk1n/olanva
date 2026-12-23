import { e164, eventCountry, normalise } from "@olanva/destinations";
import type { Config } from "./schema.js";

// D13 defaults. A CRM's own id type (hubspot_id) is one per person, like a user id.
export const ID_LIMITS: Readonly<Record<string, number>> = { user_id: 1, email: 5, phone: 5, anonymous_id: 100 };
const OTHER_LIMIT = 1;
export const DEFAULT_PRIORITY = ["user_id", "email", "phone", "anonymous_id"] as const;
// Placeholder values forms and tools send when they have nothing. They would join strangers (B73).
export const JUNK_IDS: readonly string[] = [
  "null",
  "undefined",
  "none",
  "nil",
  "n/a",
  "na",
  "unknown",
  "anonymous",
  "0",
  "-1",
  "test",
  "[object object]",
  "test@test.com",
  "test@example.com",
  "email@example.com",
  "noemail@noemail.com",
  "no@email.com",
];

export type IdentityRules = {
  limit(type: string): number;
  // Lower ranks first. A CRM's id type ranks after phone and before anonymous_id unless listed.
  rank(type: string): number;
  blocked(value: string): boolean;
  // B75: a source's standing for a trait. Lower wins. Unlisted sources tie after listed ones.
  standing(trait: string, source: string): number;
};

export function identityRules(config: Config): IdentityRules {
  const id = config.identity;
  const limits = { ...ID_LIMITS, ...id?.limits };
  const listed = id?.priority ?? [];
  const order = [...listed, ...DEFAULT_PRIORITY.filter((t) => !listed.includes(t))];
  const blocked = new Set([...JUNK_IDS, ...(id?.blocklist ?? [])].map((v) => v.trim().toLowerCase()));
  return {
    limit: (t) => limits[t] ?? OTHER_LIMIT,
    rank: (t) => (order.includes(t) ? order.indexOf(t) : order.indexOf("anonymous_id") - 0.5),
    blocked: (v) => blocked.has(v.trim().toLowerCase()),
    standing: (trait, source) => {
      const list = id?.traits[trait];
      const i = list?.indexOf(source) ?? -1;
      return i === -1 ? (list?.length ?? 0) : i;
    },
  };
}

export type Id = { type: string; value: string };
// A CRM's own id type, such as hubspot_id.
export const ID_TYPE = /^[a-z][a-z0-9_]{0,39}$/;

type Body = Record<string, any>;
const str = (v: unknown) =>
  typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined;

// An identifier as the graph keeps it: email and phone as D14 hashes them, others as given.
// The graph, suppression and erasure share it, so a person found once is found everywhere.
export function normaliseId(type: string, raw: string, country: string | undefined): string | undefined {
  return type === "email"
    ? normalise("email", raw, undefined, e164)
    : type === "phone"
      ? normalise("phone", raw, country, e164)
      : raw.slice(0, 320);
}

// The identifiers an event carries, normalised, highest priority first. Never a page-scoped id
// (B5), never a blocked value (B73). Traits only, never properties: an email in a property may be
// someone else's.
export function identifiersOf(body: Body, rules: IdentityRules, country: string | undefined): Id[] {
  const ctx = body["context"] ?? {};
  const traitOf = (k: string) =>
    str(body["type"] === "identify" ? body["traits"]?.[k] : undefined) ?? str(ctx["traits"]?.[k]);
  const out: Id[] = [];
  const add = (type: string, raw: string | undefined) => {
    if (!raw) return;
    const value = normaliseId(type, raw, eventCountry(body) ?? country);
    if (!value || rules.blocked(value) || rules.blocked(raw)) return;
    if (!out.some((i) => i.type === type && i.value === value)) out.push({ type, value });
  };
  if (ctx["ephemeral"] !== true) add("anonymous_id", str(body["anonymousId"]));
  // The same browser on another of the business's sites, as the collector found (B330).
  if (ctx["ephemeral"] !== true)
    for (const x of Array.isArray(ctx["sameAs"]) ? ctx["sameAs"].slice(0, 10) : []) add("anonymous_id", str(x));
  add("user_id", str(body["userId"]));
  add("email", traitOf("email"));
  add("phone", traitOf("phone"));
  // A CRM's own ids, Segment's shape.
  for (const x of Array.isArray(ctx["externalIds"]) ? (ctx["externalIds"] as Body[]).slice(0, 10) : []) {
    const type = str(x?.["type"])?.toLowerCase();
    if (type && ID_TYPE.test(type) && type !== "anonymous_id") add(type, str(x["id"]));
  }
  return out.sort((a, b) => rules.rank(a.type) - rules.rank(b.type));
}
