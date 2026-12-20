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
