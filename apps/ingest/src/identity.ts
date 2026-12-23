import {
  cookieValues,
  decodeOlConsent,
  decodeOlId,
  encodeOlConsent,
  encodeOlId,
  type OlConsent,
  type ClickIds,
  type OlId,
} from "@olanva/cookies";
import { uuidv7 } from "@olanva/ids";

// 400 days is Chrome's ceiling (D5).
const MAX_AGE = 400 * 24 * 60 * 60;
// B6: a new session after 30 minutes without an event.
const SESSION_GAP = 30 * 60 * 1000;

// For every path, so the site's backend gets it too (fromRequest). On the host alone, or on the
// domain the business's sites share (B330).
export const cookie = (name: string, value: string, maxAge = MAX_AGE, domain?: string) =>
  `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax${domain ? `; Domain=${domain}` : ""}`;

// B330: what the browser keeps, where its sites share a domain or not. A cookie from before they did is
// still on the host alone, where it would hide the shared one, so it is taken in and then cleared.
export function readCookies(header: string | undefined, domain?: string) {
  const ids = cookieValues(header, "ol_id").flatMap((v) => decodeOlId(v) ?? []);
  const consents = cookieValues(header, "ol_consent").flatMap((v) => decodeOlConsent(v) ?? []);
  const mine = <T extends { d?: string }>(l: T[]) => l.find((x) => x.d === domain) ?? l[0];
  const alone = (l: { d?: string }[]) => domain !== undefined && l.some((x) => x.d !== domain);
  const id = mine(ids);
  return {
    id: id && ids.reduce((a, b) => (a === b ? a : withClicksOf(a, b)), id),
    // Other ids this same browser has.
    others: [...new Set(ids.map((x) => x.a))].filter((a) => a !== id?.a),
    consent: mine(consents),
    clear: [...(alone(ids) ? ["ol_id"] : []), ...(alone(consents) ? ["ol_consent"] : [])].map((n) => cookie(n, "", 0)),
  };
}

// One id with the ad clicks of another this browser turned out to have, the later of each.
export function withClicksOf(id: OlId, other: OlId): OlId {
  const c = { ...id.c };
  for (const [k, v] of Object.entries(other.c ?? {}) as [keyof ClickIds, { v: string; t: number }][])
    if (!c[k] || v.t > c[k].t) c[k] = v;
  return { ...id, ...(Object.keys(c).length && { c }) };
}

// The id seen now: its session continued, or a new one after the gap.
export function touch(id: OlId, now: number): OlId {
  const s = id.s && now - id.s.at <= SESSION_GAP ? { ...id.s, at: now } : { id: uuidv7(), st: now, at: now };
  return { ...id, s };
}

// B10: a landing page's click ids last 90 days.
const CLICK_TTL = 90 * 24 * 60 * 60 * 1000;
export const CLICK_PARAMS = [
  "gclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "ttclid",
  "msclkid",
  "li_fat_id",
  "ScCid",
  "epik",
  "oppref",
] as const;

// The id with the landing page's click ids added (granted) or all of them dropped (not).
export function withClicks(id: OlId, clicks: Record<string, string>, allowed: boolean, now: number): OlId {
  if (!allowed) {
    const { c: _, ...rest } = id;
    return rest;
  }
  const c = { ...id.c };
  // The time a value was first seen stays, since Meta's fbc needs it (B47).
  for (const k of CLICK_PARAMS) {
    const v = clicks[k]?.slice(0, 500);
    if (v && c[k]?.v !== v) c[k] = { v, t: now };
  }
  return Object.keys(c).length ? { ...id, c } : id;
}

// The live click ids and when each was first seen (B10, B47).
export function clicksOf(id: OlId, now: number): { clickIds: ClickIds; clickSeen: Record<string, number> } | undefined {
  const clickIds: ClickIds = {};
  const clickSeen: Record<string, number> = {};
  for (const [k, v] of Object.entries(id.c ?? {})) {
    if (v && now - v.t <= CLICK_TTL) {
      clickIds[k as keyof ClickIds] = v.v;
      clickSeen[k] = v.t;
    }
  }
  return Object.keys(clickIds).length ? { clickIds, clickSeen } : undefined;
}

const on = <T extends { d?: string }>({ d: _, ...v }: T, domain?: string) => ({ ...v, ...(domain && { d: domain }) });
export const idCookie = (id: OlId, domain?: string) =>
  cookie("ol_id", encodeOlId(on(id, domain) as OlId), MAX_AGE, domain);
export const consentCookie = (v: OlConsent, domain?: string) =>
  cookie("ol_consent", encodeOlConsent(on(v, domain) as OlConsent), MAX_AGE, domain);
export const sessionOf = (id: OlId) => (id.s ? { id: id.s.id, startedAt: new Date(id.s.st).toISOString() } : undefined);
