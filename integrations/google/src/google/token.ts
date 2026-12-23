import { createSign } from "node:crypto";

// An OAuth access token for a Google service account key (the JWT bearer grant, RFC 7523),
// kept until a minute before it expires.
type Key = { client_email: string; private_key: string; token_uri?: string };
const cache = new Map<string, { token: string; until: number }>();

const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");

export function parseKey(json: string): Key | undefined {
  try {
    const k = JSON.parse(json) as Partial<Key>;
    return typeof k.client_email === "string" && typeof k.private_key === "string" ? (k as Key) : undefined;
  } catch {
    return undefined;
  }
}

export async function accessToken(keyJson: string, scope: string, fetcher: typeof fetch, now: Date): Promise<string> {
  const key = parseKey(keyJson);
  if (!key) throw new Error("the service account key is not a Google JSON key file");
  const hit = cache.get(`${key.client_email} ${scope}`);
  if (hit && hit.until > now.getTime()) return hit.token;
  const aud = key.token_uri ?? "https://oauth2.googleapis.com/token";
  const iat = Math.floor(now.getTime() / 1000);
  const claims = b64(JSON.stringify({ iss: key.client_email, scope, aud, iat, exp: iat + 3600 }));
  const unsigned = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${claims}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key).toString("base64url");
  const res = await fetcher(aud, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };
  if (!res.ok || !body.access_token)
    throw new Error(
      `Google refused the service account key: ${body.error_description ?? body.error ?? `HTTP ${res.status}`}`,
    );
  cache.set(`${key.client_email} ${scope}`, {
    token: body.access_token,
    until: now.getTime() + ((body.expires_in ?? 3600) - 60) * 1000,
  });
  return body.access_token;
}
