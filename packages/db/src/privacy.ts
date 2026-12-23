import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { identifierKeys, suppressions } from "./schema/index.js";
import type { Tx } from "./index.js";

// An identifier as suppressions and raw log keys know it (D12, B90). type and value as the
// graph keeps them (normaliseId in @olanva/config).
export const idHash = (type: string, value: string) => createHash("sha256").update(`${type}\n${value}`).digest("hex");

export type Key = { id: string; key: Buffer };
export type Sealed = { enc: "aes-256-gcm"; kid: string; iv: string; ct: string };

// The key of each identifier, made on first use.
export async function anchorKeys(tx: Tx, workspaceId: string, hashes: string[]): Promise<Map<string, Key>> {
  const unique = [...new Set(hashes)];
  if (unique.length === 0) return new Map();
  await tx
    .insert(identifierKeys)
    .values(unique.map((hash) => ({ workspaceId, hash, key: randomBytes(32).toString("base64") })))
    .onConflictDoNothing();
  const rows = await tx
    .select()
    .from(identifierKeys)
    .where(and(eq(identifierKeys.workspaceId, workspaceId), inArray(identifierKeys.hash, unique)));
  return new Map(rows.map((r) => [r.hash, { id: r.id, key: Buffer.from(r.key, "base64") }]));
}

// Keys by id, for reading lines. A key erasure deleted is missing.
export async function keysById(tx: Tx, workspaceId: string, ids: string[]): Promise<Map<string, Buffer>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(identifierKeys)
    .where(and(eq(identifierKeys.workspaceId, workspaceId), inArray(identifierKeys.id, unique)));
  return new Map(rows.map((r) => [r.id, Buffer.from(r.key, "base64")]));
}

// AES-256-GCM with a fresh IV. aad ties the text to its line, so it cannot be moved to another.
export function seal(data: Record<string, unknown>, key: Key, aad: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key.key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final(), c.getAuthTag()]);
  return { enc: "aes-256-gcm", kid: key.id, iv: iv.toString("base64"), ct: ct.toString("base64") };
}

export function unseal(s: Sealed, key: Buffer, aad: string): Record<string, unknown> {
  const ct = Buffer.from(s.ct, "base64");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(s.iv, "base64"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString("utf8")) as Record<
    string,
    unknown
  >;
}

// The hashes among these that belong to an erased person (B91).
export async function suppressed(tx: Tx, workspaceId: string, hashes: string[]): Promise<Set<string>> {
  const unique = [...new Set(hashes)];
  if (unique.length === 0) return new Set();
  const rows = await tx
    .select({ hash: suppressions.hash })
    .from(suppressions)
    .where(and(eq(suppressions.workspaceId, workspaceId), inArray(suppressions.hash, unique)));
  return new Set(rows.map((r) => r.hash));
}
