import type { Config } from "./schema.js";

// D13 defaults. A CRM's own id type (hubspot_id) is one per person, like a user id.
export const ID_LIMITS: Readonly<Record<string, number>> = { user_id: 1, email: 5, phone: 5, anonymous_id: 100 };
const OTHER_LIMIT = 1;
export const DEFAULT_PRIORITY = ["user_id", "email", "phone", "anonymous_id"] as const;
// Placeholder values forms and tools send when they have nothing. They would join strangers (B73).
export const JUNK_IDS: readonly string[] = ["null", "undefined", "none", "nil", "n/a", "na", "unknown", "anonymous", "0", "-1", "test", "[object object]", "test@test.com", "test@example.com", "email@example.com", "noemail@noemail.com", "no@email.com"];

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
