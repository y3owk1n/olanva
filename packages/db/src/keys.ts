import { createHash, randomBytes } from "node:crypto";

export function newWriteKey(): string {
  return `wk_${randomBytes(18).toString("base64url")}`;
}

export function newSecret(): string {
  return `sk_${randomBytes(32).toString("base64url")}`;
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

// Admin API keys (prd/architecture.md, Accounts).
export function newApiKey(): string {
  return `fwk_${randomBytes(32).toString("base64url")}`;
}
