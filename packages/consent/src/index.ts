// Consent as the page and the collector apply it (prd/architecture.md, Config). Dependency free,
// so it goes into the browser bundle as well.

export type Adapter =
  | { adapter: "tcf"; map: Record<string, number[]> }
  | { adapter: "gpp"; map: Record<string, number[]>; optOut: string[] }
  | { adapter: "gcm"; map: Record<string, string[]> }
  | { adapter: "onetrust"; map: Record<string, string[]> }
  | { adapter: "cookiebot"; map: Record<string, string[]> }
  | { adapter: "api" }
  | { adapter: "none"; granted: string[] };

export type ConsentItem = { purposes: string[]; adapter: Adapter; gpc: { deny: string[] } };
export type IdentityItem = { purpose: string; clickIds: { purpose: string; param?: string | undefined } };

// The published consent and identity items with their defaults filled in.
export type Policy = ConsentItem & { identity: IdentityItem };

export const DEFAULT_CONSENT: ConsentItem = {
  purposes: ["analytics", "marketing", "personalization"],
  adapter: { adapter: "none", granted: [] },
  gpc: { deny: ["marketing"] },
};
export const DEFAULT_IDENTITY: IdentityItem = { purpose: "analytics", clickIds: { purpose: "marketing" } };

export function policy(consent?: ConsentItem, identity?: IdentityItem): Policy {
  return { ...(consent ?? DEFAULT_CONSENT), identity: identity ?? DEFAULT_IDENTITY };
}

// What the answer grants: necessary, then the listed purposes it names, less GPC's denials (B54).
export function granted(p: Policy, purposes: readonly string[], gpc: boolean): string[] {
  const deny = gpc ? p.gpc.deny : [];
  return ["necessary", ...p.purposes.filter((x) => purposes.includes(x) && !deny.includes(x))];
}

// A destination or browser part may have the event only with all its purposes (B50, B51).
export const allows = (purposes: readonly string[], needs: readonly string[]): boolean =>
  needs.every((x) => x === "necessary" || purposes.includes(x));

// What a CMP reports, read from its own API (prd/research.md, Consent and law).
export type CmpState =
  | { adapter: "tcf"; gdprApplies?: boolean | undefined; consents: Record<string, boolean> }
  | { adapter: "gpp"; applicable: number[]; sections: Record<string, unknown> }
  | { adapter: "gcm"; state: Record<string, string> }
  | { adapter: "onetrust"; groups: string[] }
  | { adapter: "cookiebot"; consent: Record<string, boolean> };

const every = <T>(map: Record<string, T[]>, purposes: string[], has: (x: T) => boolean) =>
  purposes.filter((p) => (map[p]?.length ? map[p]!.every(has) : false));

// One section's fields, whether the CMP gives an array of segments (the GPP spec) or one object (IAB's library).
const fields = (v: unknown): Record<string, unknown> =>
  Array.isArray(v) ? Object.assign({}, ...v) : ((v as Record<string, unknown>) ?? {});

// TCF purpose bits as GPP gives them: booleans or 0 and 1, purpose 1 first.
const bit = (v: unknown, id: number) => (Array.isArray(v) ? v[id - 1] === true || v[id - 1] === 1 : false);

const US_OPT_OUTS = ["SaleOptOut", "SharingOptOut", "TargetedAdvertisingOptOut", "MspaOptOut"];

// The purposes a CMP's state grants under the workspace's adapter map (B53).
// The purposes a visitor opted out of: under GPP, a US section's opt-out of sale, sharing or
// targeted advertising (1 means opted out). A choice, though the rest of the state is a default.
export function optedOut(p: Policy, s: CmpState): string[] {
  if (s.adapter !== "gpp" || p.adapter.adapter !== "gpp") return [];
  const us = Object.entries(s.sections)
    .filter(([k]) => k.startsWith("us"))
    .map(([, v]) => fields(v));
  return us.some((f) => US_OPT_OUTS.some((k) => f[k] === 1)) ? p.adapter.optOut : [];
}

export function fromCmp(p: Policy, s: CmpState): string[] {
  const a = p.adapter;
  if (a.adapter !== s.adapter) return [];
  switch (s.adapter) {
    case "tcf":
      // Outside the GDPR the CMP gives no purpose data, and nothing is withheld.
      if (s.gdprApplies === false) return p.purposes;
      return every((a as { map: Record<string, number[]> }).map, p.purposes, (id) => s.consents[String(id)] === true);
    case "gpp": {
      const { map } = a as { map: Record<string, number[]> };
      // [-1]: no section applies.
      if (s.applicable.includes(-1)) return p.purposes;
      // A section this does not read grants nothing, and so does no section at all.
      if (s.applicable.length === 0 || s.applicable.some((id) => id !== 2 && (id < 7 || id > 27))) return [];
      let out = p.purposes;
      if (s.applicable.includes(2)) {
        const eu = fields(s.sections["tcfeuv2"]);
        const consents = eu["PurposeConsents"] ?? eu["PurposeConsent"];
        out = every(map, out, (id) => bit(consents, id));
      }
      return out.filter((x) => !optedOut(p, s).includes(x));
    }
    case "gcm":
      // Google counts a signal never set as granted. Here every listed signal must be granted.
      return every((a as { map: Record<string, string[]> }).map, p.purposes, (sig) => s.state[sig] === "granted");
    case "onetrust":
      return every((a as { map: Record<string, string[]> }).map, p.purposes, (g) => s.groups.includes(g));
    case "cookiebot":
      return every((a as { map: Record<string, string[]> }).map, p.purposes, (c) => s.consent[c] === true);
  }
}

// A starting map for each consent tool, from the ids each one usually uses
// (prd/research.md). The workspace edits it from there.
const STARTS: Record<string, Record<string, (number | string)[]>> = {
  tcf: { analytics: [1, 8], marketing: [1, 3, 4], personalization: [1, 5, 6] },
  gcm: {
    analytics: ["analytics_storage"],
    marketing: ["ad_storage", "ad_user_data", "ad_personalization"],
    personalization: ["personalization_storage"],
  },
  onetrust: { analytics: ["C0002"], marketing: ["C0004"], personalization: ["C0003"] },
  cookiebot: { analytics: ["statistics"], marketing: ["marketing"], personalization: ["preferences"] },
};

export function startAdapter(kind: Adapter["adapter"], purposes: string[]): Adapter {
  if (kind === "api") return { adapter: "api" };
  if (kind === "none") return { adapter: "none", granted: [] };
  const start = STARTS[kind === "gpp" ? "tcf" : kind]!;
  const map = Object.fromEntries(purposes.filter((p) => start[p]).map((p) => [p, start[p]!]));
  return kind === "gpp"
    ? { adapter: "gpp", map: map as Record<string, number[]>, optOut: purposes.filter((p) => p === "marketing") }
    : ({ adapter: kind, map } as Adapter);
}
