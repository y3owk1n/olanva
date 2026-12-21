// fw_id and fw_consent (prd/architecture.md, Cookies). Dependency free so the
// collector and the server SDK share it in any runtime.

export type ClickIds = Partial<Record<"gclid" | "gbraid" | "wbraid" | "fbclid" | "ttclid" | "msclkid" | "li_fat_id" | "ScCid" | "epik", string>>;

export type FwId = {
  a: string;
  s?: { id: string; st: number; at: number };
  c?: Partial<Record<keyof ClickIds, { v: string; t: number }>>;
};

export type FwConsent = { p: string[]; t: number; cv: string };

function toBase64Url(s: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function encode(value: unknown): string {
  return `1.${toBase64Url(JSON.stringify(value))}`;
}

// Undefined for a missing, foreign or damaged value, never a throw.
function decode(raw: string | undefined): unknown {
  if (!raw?.startsWith("1.")) return undefined;
  try {
    return JSON.parse(fromBase64Url(raw.slice(2)));
  } catch {
    return undefined;
  }
}

export const encodeFwId = (v: FwId): string => encode(v);
export const encodeFwConsent = (v: FwConsent): string => encode(v);

export function decodeFwId(raw: string | undefined): FwId | undefined {
  const v = decode(raw) as FwId | undefined;
  return v && typeof v.a === "string" ? v : undefined;
}

export function decodeFwConsent(raw: string | undefined): FwConsent | undefined {
  const v = decode(raw) as FwConsent | undefined;
  return v && Array.isArray(v.p) && v.p.every((p) => typeof p === "string") ? v : undefined;
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (!name || name in out) continue;
    let value = part.slice(i + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

// The vendor cookies a site's pages set, as vendors take them on their server APIs (B20, B41).
export function vendorCookies(cookies: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(cookies)) if (["_fbp", "_fbc", "_ttp", "_scid", "_epik", "_ga", "_gcl_aw"].includes(k) || k.startsWith("_ga_")) out[k] = v;
  return out;
}

export { clientIp, type IpOptions } from "./ip.js";
