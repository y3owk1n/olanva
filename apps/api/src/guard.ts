import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { sql } from "drizzle-orm";
import { clientIp, network, type IpOptions } from "@olanva/cookies";
import { asSystem, type Db } from "@olanva/db";
import type { Env } from "./context.js";

// B296: what a browser is told of the console, so a mistake in a page can't load someone else's
// script, send what it holds elsewhere, or be framed by another site.
export function headers(publicUrl: string): MiddlewareHandler<Env> {
  const https = publicUrl.startsWith("https:");
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
  return async (c, next) => {
    await next();
    const set = (k: string, v: string) => c.res.headers.has(k) || c.res.headers.set(k, v);
    // B337: a client's link may name one site that shows it. Everything else is shown nowhere but here.
    const by = c.get("framedBy");
    set("content-security-policy", `${csp}; frame-ancestors ${by ?? "'none'"}`);
    set("x-content-type-options", "nosniff");
    if (!by) set("x-frame-options", "DENY");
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
  const env = c.env as
    | {
        incoming?: { socket?: { remoteAddress?: string } };
        server?: { incoming?: { socket?: { remoteAddress?: string } } };
      }
    | undefined;
  return (env?.server ?? env)?.incoming?.socket?.remoteAddress;
};
export const ipOf = (c: Context, ip: IpOptions): string => clientIp((n) => c.req.header(n), peerOf(c), ip) ?? "unknown";

const MINUTES = 15;
// What tries are counted by, and the most in a quarter of an hour before a wait.
export type Counted = { key: string; most: number }[];
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const counted = {
  // A password: by one address for one account, by one address for any, and for one account from
  // anywhere, which is high so nobody can lock a person out cheaply.
  password(ip: string, account: string): Counted {
    const [a, from] = [account.trim().toLowerCase(), network(ip)];
    return [
      { key: hash(`pair\n${from}\n${a}`), most: 8 },
      { key: hash(`ip\n${from}`), most: 40 },
      ...(a ? [{ key: hash(`email\n${a}`), most: 100 }] : []),
    ];
  },
  // The second step, by the sign-in it finishes, so a stranger's wrong codes hold up nobody else.
  code: (pending: string): Counted => [{ key: hash(`code\n${pending}`), most: 8 }],
  // The code for the first account.
  first: (ip: string): Counted => [{ key: hash(`first\n${network(ip)}`), most: 8 }],
  // Someone signed in who is asked for their password again.
  self: (email: string): Counted => [{ key: hash(`self\n${email}`), most: 8 }],
};

// B297: keeps the count in the database, so every api process counts together. Kept as hashes, as a
// typed email may be anyone's.
export function tries(db: Db, now: () => Date) {
  const since = () => new Date(now().getTime() - MINUTES * 60_000);
  return {
    // Counts a try before it is made, so many at once can't all slip past. Minutes to wait instead,
    // and then nothing is counted, so one address held up can't use up an account's.
    async take(by: Counted): Promise<number | undefined> {
      const ks = [...by].sort((a, b) => (a.key < b.key ? -1 : 1));
      const list = sql`${sql.param(ks.map((k) => k.key))}::text[]`;
      return asSystem(db, async (tx) => {
        await tx.execute(sql`delete from sign_in_tries where started_at < ${since()} and key <> all(${list})`);
        // Holds the rows, in one order, until this is decided.
        const r = await tx.execute<{
          key: string;
          count: number;
          at: Date;
        }>(sql`insert into sign_in_tries (key, count, started_at) select k, 0, ${now()} from unnest(${list}) k
          on conflict (key) do update set count = case when sign_in_tries.started_at > ${since()} then sign_in_tries.count else 0 end, started_at = case when sign_in_tries.started_at > ${since()} then sign_in_tries.started_at else excluded.started_at end
          returning key, count, started_at as at`);
        const over = r.rows
          .filter((x) => x.count >= ks.find((k) => k.key === x.key)!.most)
          .map((x) => new Date(x.at).getTime() + MINUTES * 60_000 - now().getTime());
        if (over.length) return Math.max(1, Math.ceil(Math.max(...over) / 60_000));
        await tx.execute(sql`update sign_in_tries set count = count + 1 where key = any(${list})`);
        return undefined;
      });
    },
    // It was right. The first count starts again, and the others forget this one try.
    async right(by: Counted): Promise<void> {
      await asSystem(db, async (tx) => {
        for (const k of [...by].sort((a, b) => (a.key < b.key ? -1 : 1)))
          await tx.execute(
            sql`update sign_in_tries set count = ${k.key === by[0]!.key ? sql`0` : sql`greatest(0, count - 1)`} where key = ${k.key}`,
          );
      });
    },
  };
}
