import { createHmac, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";

// B384: while nobody has an account, whoever can read this server's logs makes the first one, with a code
// printed there. It comes from the install's own secret, so every process knows it and none is stored.
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function firstCode(secret: string): string {
  const bytes = createHmac("sha256", secret).update("olanva first account").digest().subarray(0, 12);
  return [...bytes]
    .map((b) => LETTERS[b & 31])
    .join("")
    .replace(/(.{4})(?=.)/g, "$1-");
}

export function isFirstCode(secret: string, typed: string): boolean {
  const bare = (s: string) => Buffer.from(s.toUpperCase().replace(/[^0-9A-Z]/g, ""));
  const [a, b] = [bare(firstCode(secret)), bare(typed)];
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function noAccounts(db: Pick<Pool, "query">): Promise<boolean> {
  const { rows } = await db.query<{ none: boolean }>(`select not exists (select 1 from auth."user") as none`);
  return rows[0]!.none;
}
