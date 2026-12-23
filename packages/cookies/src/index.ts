// ol_id and ol_consent (prd/architecture.md, Cookies). Dependency free so the
// collector and the server SDK share it in any runtime.

// What ad platforms add to a link to know the click by. The only list of them (B10).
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
  "rdt_cid",
] as const;
export type ClickIds = Partial<Record<(typeof CLICK_PARAMS)[number], string>>;

export type OlId = {
  a: string;
  s?: { id: string; st: number; at: number };
  c?: Partial<Record<keyof ClickIds, { v: string; t: number }>>;
  // The domain it is shared on by the business's sites (B330).
  d?: string;
};

export type OlConsent = { p: string[]; t: number; cv: string; d?: string };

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

export const encodeOlId = (v: OlId): string => encode(v);
export const encodeOlConsent = (v: OlConsent): string => encode(v);

export function decodeOlId(raw: string | undefined): OlId | undefined {
  const v = decode(raw) as OlId | undefined;
  return v && typeof v.a === "string" ? v : undefined;
}

export function decodeOlConsent(raw: string | undefined): OlConsent | undefined {
  const v = decode(raw) as OlConsent | undefined;
  return v && Array.isArray(v.p) && v.p.every((p) => typeof p === "string") ? v : undefined;
}

// Every value a cookie was sent with. One set for a host and one for its domain both come.
export function cookieValues(header: string | null | undefined, name: string): string[] {
  return (header ?? "")
    .split(";")
    .flatMap((part) =>
      part.slice(0, part.indexOf("=")).trim() === name ? [part.slice(part.indexOf("=") + 1).trim()] : [],
    );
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
  for (const [k, v] of Object.entries(cookies))
    if (
      ["_fbp", "_fbc", "_ttp", "_scid", "_epik", "__obref", "__oppref", "_ga", "_gcl_aw"].includes(k) ||
      k.startsWith("_ga_")
    )
      out[k] = v;
  return out;
}

export { clientIp, isRange, network, within, type IpOptions } from "./ip.js";

// The site's own proxy and private networks, unless OLANVA_TRUSTED_PROXIES says otherwise.
export const PRIVATE_RANGES = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "::1/128", "fc00::/7"];
