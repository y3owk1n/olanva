import { decodeOlConsent, decodeOlId, encodeOlId, parseCookies, type ClickIds, type OlId } from "@olanva/cookies";
import { uuidv7 } from "@olanva/ids";

// 400 days is Chrome's ceiling (D5).
const MAX_AGE = 400 * 24 * 60 * 60;
// B6: a new session after 30 minutes without an event.
const SESSION_GAP = 30 * 60 * 1000;

// Host only, for every path, so the site's backend gets it too (fromRequest).
export const cookie = (name: string, value: string, maxAge = MAX_AGE) => `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

export function readCookies(header: string | undefined) {
  const c = parseCookies(header);
  return { id: decodeOlId(c["ol_id"]), consent: decodeOlConsent(c["ol_consent"]) };
}

// The id seen now: its session continued, or a new one after the gap.
export function touch(id: OlId, now: number): OlId {
  const s = id.s && now - id.s.at <= SESSION_GAP ? { ...id.s, at: now } : { id: uuidv7(), st: now, at: now };
  return { ...id, s };
}

// B10: a landing page's click ids last 90 days.
const CLICK_TTL = 90 * 24 * 60 * 60 * 1000;
export const CLICK_PARAMS = ["gclid", "gbraid", "wbraid", "fbclid", "ttclid", "msclkid", "li_fat_id", "ScCid", "epik"] as const;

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

export const idCookie = (id: OlId) => cookie("ol_id", encodeOlId(id));
export const sessionOf = (id: OlId) => (id.s ? { id: id.s.id, startedAt: new Date(id.s.st).toISOString() } : undefined);
