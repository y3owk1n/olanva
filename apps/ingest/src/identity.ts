import { decodeFwConsent, decodeFwId, encodeFwId, parseCookies, type FwId } from "@fluxwren/cookies";
import { uuidv7 } from "@fluxwren/ids";

// 400 days is Chrome's ceiling (D5).
const MAX_AGE = 400 * 24 * 60 * 60;
// B6: a new session after 30 minutes without an event.
const SESSION_GAP = 30 * 60 * 1000;

// Host only, for every path, so the site's backend gets it too (fromRequest).
export const cookie = (name: string, value: string, maxAge = MAX_AGE) => `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

export function readCookies(header: string | undefined) {
  const c = parseCookies(header);
  return { id: decodeFwId(c["fw_id"]), consent: decodeFwConsent(c["fw_consent"]) };
}

// The id seen now: its session continued, or a new one after the gap.
export function touch(id: FwId, now: number): FwId {
  const s = id.s && now - id.s.at <= SESSION_GAP ? { ...id.s, at: now } : { id: uuidv7(), st: now, at: now };
  return { ...id, s };
}

export const idCookie = (id: FwId) => cookie("fw_id", encodeFwId(id));
export const sessionOf = (id: FwId) => (id.s ? { id: id.s.id, startedAt: new Date(id.s.st).toISOString() } : undefined);
