// Normalising personal fields before hashing (D14, B45). Pure and dependency free, so browser
// parts share it. Phone numbers need country metadata, so the caller passes its own E.164 reader.

// email_google drops the dots of a Gmail address (GA4 and the Google tag). email_google_dm also
// drops its +tag (Data Manager).
// email_bare drops the dots and +tag of any address (Microsoft Ads). name_plain drops punctuation (Meta
// and Snapchat), and name_bare spaces too (LinkedIn).
export type HashKind =
  | "email"
  | "email_google"
  | "email_google_dm"
  | "email_bare"
  | "phone"
  | "phone_digits"
  | "name"
  | "name_plain"
  | "name_bare"
  | "city"
  | "state"
  | "zip"
  | "country"
  | "id";

const GMAIL = /^(.+)@(gmail\.com|googlemail\.com)$/;
function gmail(email: string, tag: boolean): string {
  const m = GMAIL.exec(email);
  if (!m) return email;
  const local = (tag ? m[1]!.split("+")[0]! : m[1]!).replace(/\./g, "");
  return `${local}@${m[2]}`;
}
export type Hashed = { path: string; kind: HashKind };
export type E164 = (value: string, country: string | undefined) => string | undefined;

const SHA256 = /^[0-9a-f]{64}$/i;
export const isHashed = (v: string) => SHA256.test(v);

export function normalise(kind: HashKind, value: string, country: string | undefined, e164: E164): string | undefined {
  const v = value.trim();
  if (!v) return undefined;
  switch (kind) {
    case "email":
    case "email_google":
    case "email_google_dm":
    case "email_bare": {
      const e = v.toLowerCase().replace(/\s/g, "");
      if (!e.includes("@")) return undefined;
      if (kind === "email_bare") {
        const at = e.lastIndexOf("@");
        return `${e.slice(0, at).split("+")[0]!.replace(/\./g, "")}${e.slice(at)}`;
      }
      return kind === "email" ? e : gmail(e, kind === "email_google_dm");
    }
    case "phone":
      return e164(v, country);
    case "phone_digits":
      return e164(v, country)?.slice(1);
    case "name":
      return v.toLowerCase();
    case "name_plain":
      return v.toLowerCase().replace(/\p{P}/gu, "").replace(/\s+/g, " ").trim() || undefined;
    case "name_bare":
    case "city":
    case "state":
      return v.toLowerCase().replace(/[\s\p{P}]/gu, "") || undefined;
    case "country":
      return v.toLowerCase();
    case "zip": {
      const z = v.toLowerCase().replace(/[\s-]/g, "");
      return country === "US" ? z.slice(0, 5) : z;
    }
    case "id":
      return v;
  }
}

// Only a number already in international form, for the page, which has no country metadata.
export const e164Plain: E164 = (v) => {
  const digits = v.replace(/[^\d+]/g, "").replace(/^00/, "+");
  return /^\+[1-9]\d{6,14}$/.test(digits) ? digits : undefined;
};

type Node = Record<string, unknown>;

// Each value at the hashed paths replaced by fn's answer, or removed when it has none.
export async function rewrite(
  payload: unknown,
  hashed: readonly Hashed[],
  fn: (value: string, kind: HashKind) => Promise<string | undefined> | string | undefined,
): Promise<void> {
  for (const { path, kind } of hashed) {
    const keys = path.split(".");
    let node = payload as Node | undefined;
    for (const k of keys.slice(0, -1))
      node = node && Object.hasOwn(node, k) && typeof node[k] === "object" ? (node[k] as Node) : undefined;
    const last = keys.at(-1)!;
    if (!node || !Object.hasOwn(node, last) || node[last] === undefined || node[last] === null) continue;
    const raw = node[last];
    const list = (Array.isArray(raw) ? raw : [raw])
      .filter((x): x is string | number => typeof x === "string" || typeof x === "number")
      .map(String);
    const out: string[] = [];
    for (const v of list) {
      const done = isHashed(v) ? v.toLowerCase() : await fn(v, kind);
      if (done && !out.includes(done)) out.push(done);
    }
    if (out.length === 0) delete node[last];
    else node[last] = Array.isArray(raw) ? out : out[0];
  }
}

// The country an event names for its person, for phone numbers without one (B45).
export function eventCountry(e: Record<string, any>): string | undefined {
  const c =
    e["context"]?.["traits"]?.["address"]?.["country"] ??
    e["traits"]?.["address"]?.["country"] ??
    e["properties"]?.["country"] ??
    e["context"]?.["location"]?.["country"];
  return typeof c === "string" && /^[a-z]{2}$/i.test(c.trim()) ? c.trim().toUpperCase() : undefined;
}
