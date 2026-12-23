import { createHash, createPrivateKey, createPublicKey, createSign } from "node:crypto";
import type { z } from "zod";
import { defineDestination, type DestinationModule, type Warehouse } from "./destination.js";

export * from "./rows.js";

type Def<S> = {
  name: string;
  title: string;
  settings: z.ZodType<S>;
  secrets: readonly string[];
  guide?: readonly string[];
  warehouse: Warehouse<S>;
};

// A warehouse destination (D34): no rules, no paths, loaded from the raw log. Erasure deletes the
// person's rows by the key each row carries (B105).
export function defineWarehouse<S>(d: Def<S>): DestinationModule<S> {
  const w = d.warehouse;
  return defineDestination<S>({
    ...d,
    category: "warehouse",
    defaultPath: "server",
    purposes: ["analytics"],
    map: () => null,
    validate: () => [],
    maxEventAgeMs: Number.POSITIVE_INFINITY,
    async check(s, ctx) {
      try {
        const tables = await w.columns(s, ctx);
        return { ok: true, message: `Reached the warehouse (${Object.keys(tables).length} tables)` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    async erase(ids, s, ctx) {
      const keys = ids.filter((i) => i.type !== "profile").map((i) => i.key);
      const profiles = ids.filter((i) => i.type === "profile").map((i) => i.value);
      const tables = await w.columns(s, ctx);
      let n = 0;
      for (const [table, cols] of Object.entries(tables)) {
        if (table === "profiles" && profiles.length && "id" in cols) await w.remove(table, "id", profiles, s, ctx);
        else if ("person_key" in cols && keys.length) await w.remove(table, "person_key", keys, s, ctx);
        else continue;
        n++;
      }
      return { status: "confirmed", message: `deleted their rows from ${n} tables` };
    },
  });
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

// An RS256 JSON web token.
export function signJwt(claims: Record<string, unknown>, privateKeyPem: string): string {
  const head = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
  const sig = createSign("RSA-SHA256").update(head).sign(createPrivateKey(privateKeyPem));
  return `${head}.${b64url(sig)}`;
}

// SHA256:<base64 of the DER public key>, as Snowflake names a key.
export function keyFingerprint(privateKeyPem: string): string {
  const der = createPublicKey(createPrivateKey(privateKeyPem)).export({ type: "spki", format: "der" });
  return `SHA256:${createHash("sha256").update(der).digest("base64")}`;
}

// B113: a marketer's query as one read-only SELECT of at most limit rows. As a subquery, a
// statement that writes is a syntax error on every engine here.
export function readOnly(sql: string, limit: number): string {
  const body = sql.trim().replace(/;\s*$/, "");
  if (body.includes(";")) throw new Error("one query only, without ;");
  return `select * from (${body}) as q limit ${Math.floor(limit)}`;
}

// Rows in chunks of at most n rows and about max bytes of JSON. size: what a row takes, when it is sent some other way.
export function chunks<T>(
  rows: T[],
  n: number,
  max = 2_000_000,
  sizeOf: (row: T) => number = (r) => Buffer.byteLength(JSON.stringify(r)),
): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let size = 0;
  for (const r of rows) {
    const s = sizeOf(r);
    if (cur.length && (cur.length >= n || size + s > max)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(r);
    size += s;
  }
  if (cur.length) out.push(cur);
  return out;
}

// The body of a failed answer, for the load's error.
export async function failure(what: string, res: Response): Promise<Error> {
  const text = await res.text();
  let msg = text.slice(0, 500);
  try {
    const b = JSON.parse(text) as Record<string, any>;
    msg = b["error"]?.["message"] ?? b["message"] ?? msg;
  } catch {
    // not JSON
  }
  return new Error(`${what}: HTTP ${res.status} ${msg}`.trim());
}
