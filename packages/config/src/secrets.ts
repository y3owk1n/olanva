import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Vendor credentials at rest, AES-256-GCM under OLANVA_SECRET_KEY (D19).

export function secretKey(base64: string | undefined): Buffer {
  if (!base64) throw new Error("OLANVA_SECRET_KEY is not set. Generate one with: openssl rand -base64 32");
  const key = Buffer.from(base64, "base64");
  if (key.length !== 32) throw new Error(`OLANVA_SECRET_KEY must be 32 bytes, base64. It is ${key.length} bytes`);
  return key;
}

export function encryptSecrets(key: Buffer, values: Record<string, string>): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(values), "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(".");
}

export function decryptSecrets(key: Buffer, sealed: string): Record<string, string> {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("unreadable sealed secret");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8")) as Record<
    string,
    string
  >;
}

// What the console may show of a secret (B124).
export function hint(secret: string): string {
  return secret.length <= 4 ? "****" : secret.slice(-4);
}
