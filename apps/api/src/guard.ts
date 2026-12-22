import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { sql } from "drizzle-orm";
import { clientIp, type IpOptions } from "@olanva/cookies";
import { asSystem, type Db } from "@olanva/db";

// B296: what a browser is told of the console, so a mistake in a page can't load someone else's
// script, send what it holds elsewhere, or be framed by another site.
export function headers(publicUrl: string): MiddlewareHandler {
  const https = publicUrl.startsWith("https:");
  const csp = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", ...(https ? ["upgrade-insecure-requests"] : [])].join("; ");
  return async (c, next) => {
    await next();
    const set = (k: string, v: string) => c.res.headers.has(k) || c.res.headers.set(k, v);
    set("content-security-policy", csp);
    set("x-content-type-options", "nosniff");
    set("x-frame-options", "DENY");
    set("referrer-policy", "same-origin");
    set("permissions-policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()");
    set("cross-origin-opener-policy", "same-origin-allow-popups");
    if (https) set("strict-transport-security", "max-age=31536000");
    // What the api answers is one person's, and no proxy's to keep.
    if (c.req.path.startsWith("/api/")) set("cache-control", "no-store");
  };
}

// Who is asking, by the proxies this install trusts.
const peerOf = (c: Context): string | undefined => {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } }; server?: { incoming?: { socket?: { remoteAddress?: string } } } } | undefined;
  return (env?.server ?? env)?.incoming?.socket?.remoteAddress;
};
export const ipOf = (c: Context, ip: IpOptions): string => clientIp((n) => c.req.header(n), peerOf(c), ip) ?? "unknown";

const MINUTES = 15;
// Wrong tries in a quarter of an hour before a wait: by one address for one account, by one address
// for any, and for one account from anywhere, which is high so nobody can lock a person out cheaply.
const MOST = { pair: 8, ip: 40, email: 100 };

// B297: keeps the count in the database, so every api process counts together. Kept as hashes, as a
// typed email may be anyone's.
export function tries(db: Db, now: () => Date) {
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const keys = (ip: string, account: string) => {
    const a = account.trim().toLowerCase();
    return [{ key: hash(`pair\n${ip}\n${a}`), most: MOST.pair }, { key: hash(`ip\n${ip}`), most: MOST.ip }, ...(a ? [{ key: hash(`email\n${a}`), most: MOST.email }] : [])];
  };
  const since = () => new Date(now().getTime() - MINUTES * 60_000);
  return {
    // Minutes to wait, or nothing.
    async wait(ip: string, account: string): Promise<number | undefined> {
      const ks = keys(ip, account);
      const r = await asSystem(db, (tx) => tx.execute<{ key: string; count: number; at: Date }>(sql`select key, count, started_at as at from sign_in_tries where key = any(${sql.param(ks.map((k) => k.key))}::text[]) and started_at > ${since()}`));
      const over = r.rows.filter((x) => x.count >= ks.find((k) => k.key === x.key)!.most).map((x) => new Date(x.at).getTime() + MINUTES * 60_000 - now().getTime());
      return over.length ? Math.max(1, Math.ceil(Math.max(...over) / 60_000)) : undefined;
    },
    async wrong(ip: string, account: string): Promise<void> {
      await asSystem(db, async (tx) => {
        await tx.execute(sql`insert into sign_in_tries (key, count, started_at) select k, 1, ${now()} from unnest(${sql.param(keys(ip, account).map((k) => k.key).sort())}::text[]) k
          on conflict (key) do update set count = case when sign_in_tries.started_at > ${since()} then sign_in_tries.count + 1 else 1 end, started_at = case when sign_in_tries.started_at > ${since()} then sign_in_tries.started_at else excluded.started_at end`);
        await tx.execute(sql`delete from sign_in_tries where started_at < ${since()}`);
      });
    },
    // The right password clears that address's tries for that account, and no more.
    async right(ip: string, account: string): Promise<void> {
      await asSystem(db, (tx) => tx.execute(sql`delete from sign_in_tries where key = ${keys(ip, account)[0]!.key}`));
    },
  };
}
