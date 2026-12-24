import { logged } from "./security-log.js";
import type { Account, LogEntry, LogStream } from "@olanva/api-types";
import { randomBytes } from "node:crypto";
import { desc, eq, lt, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { PRIVATE_RANGES, type IpOptions } from "@olanva/cookies";
import { COMPANY } from "@olanva/auth";
import { encryptSecrets } from "@olanva/config";
import { apiKeys, asSystem, instanceSettings, logStream, securityLog, type Db, type Tx } from "@olanva/db";
import { sendLog } from "@olanva/insights";
import { body } from "./body.js";
import { answer, ApiError, type ApiDeps, type Env, isAdmin } from "./context.js";
import { fromDirectory } from "./directory.js";
import { counted, ipOf, tries, type Counted } from "./guard.js";

// Who may use this install, and what was done to it (B296 to B300).

const PASSWORD = "credential";
const PENDING = /(?:^|;\s*)[^=;]*two_factor=([^;]+)/;
const REQUIRE = "require_two_step";
export async function twoStepRequired(db: Db): Promise<boolean> {
  const [r] = await asSystem(db, (tx) =>
    tx.select({ value: instanceSettings.value }).from(instanceSettings).where(eq(instanceSettings.key, REQUIRE)),
  );
  return r?.value === true;
}
// B298: whether someone still has to add their second step. One who came in through the company
// answers to the company's own rules.
export async function owesTwoStep(
  db: Db,
  {
    user,
    session,
  }: {
    user: { id: string; twoFactorEnabled?: boolean | null | undefined };
    session: { via?: string | null | undefined };
  },
): Promise<boolean> {
  if (user.twoFactorEnabled || session.via === COMPANY || !(await twoStepRequired(db))) return false;
  return (
    (
      await asSystem(db, (tx) =>
        tx.execute(sql`select 1 from auth.account where "userId" = ${user.id} and "providerId" = ${PASSWORD}`),
      )
    ).rows.length > 0
  );
}

// Better Auth has far more endpoints than the console uses. Only these answer, so none of the rest
// is a way around what this api checks and logs.
const OPEN = new Set([
  "GET /get-session",
  "POST /sign-in/email",
  "POST /sign-in/oauth2",
  "POST /sign-in/social",
  "GET /oauth2/callback/sso",
  "GET /callback/sso",
  "GET /error",
  "POST /sign-out",
  "POST /change-password",
  "POST /two-factor/enable",
  "POST /two-factor/disable",
  "POST /two-factor/verify-totp",
  "POST /two-factor/verify-backup-code",
  "POST /two-factor/generate-backup-codes",
  "POST /revoke-other-sessions",
]);
// Asked of someone signed in, with their password again. Whoever holds only their session has to guess
// it here, so these are counted as signing in is (B297).
const ASKS = new Set([
  "/change-password",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/generate-backup-codes",
]);
const LOGGED: Record<string, string> = {
  "/change-password": "password.change",
  "/two-factor/disable": "two-step.off",
  "/two-factor/generate-backup-codes": "two-step.new-codes",
  "/revoke-other-sessions": "session.revoke-others",
};

export function signIn(deps: ApiDeps) {
  const ip: IpOptions = deps.ip ?? { trusted: PRIVATE_RANGES };
  const guard = tries(deps.db, deps.now);
  const emailOf = async (headers: Headers) =>
    (await deps.auth.api.getSession({ headers }).catch(() => null))?.user.email ?? null;
  return async (c: Context): Promise<Response> => {
    const path = c.req.path.slice("/api/auth".length);
    if (!OPEN.has(`${c.req.method} ${path}`)) return c.json({ message: "no such route" }, 404);
    const from = ipOf(c, ip);
    // Better Auth reads a form too, which a page on another site could send.
    const type = c.req.header("content-type");
    if ((type || path === "/sign-in/email") && !/^application\/json\b/i.test(type ?? ""))
      return c.json({ message: "send it as JSON" }, 415);
    let account = "";
    if (path === "/sign-in/email")
      account = String(
        (
          (await c.req.raw
            .clone()
            .json()
            .catch(() => ({}))) as { email?: unknown }
        ).email ?? "",
      ).slice(0, 320);
    const code = path.startsWith("/two-factor/verify-");
    // Who is signed in as it is asked. With a code, they are proving their new second step.
    const before = LOGGED[path] || code || ASKS.has(path) ? await emailOf(c.req.raw.headers) : null;
    const pending = PENDING.exec(c.req.header("cookie") ?? "")?.[1];
    const by: Counted | undefined =
      path === "/sign-in/email"
        ? counted.password(from, account)
        : before && (code || ASKS.has(path))
          ? counted.self(before)
          : code && pending
            ? counted.code(pending)
            : undefined;
    const wait = by && (await guard.take(by));
    if (wait)
      return c.json(
        { message: `Too many tries. Wait ${wait} ${wait === 1 ? "minute" : "minutes"}, then try again` },
        429,
        { "retry-after": String(wait * 60) },
      );
    const res = await deps.auth.handler(c.req.raw);
    const say = (action: string, actor: string | null, detail?: Record<string, unknown>) =>
      asSystem(deps.db, (tx) => logged(tx, { at: deps.now(), actor, action, ip: from, detail }));
    if (by && (res.ok || res.status >= 500)) await guard.right(by);
    else if (by && before) await say("password.wrong", before);
    else if (by) {
      // Only an account that exists is named, as what was typed may be a password.
      const known = account
        ? (
            await asSystem(deps.db, (tx) =>
              tx.execute<{ email: string }>(sql`select email from auth."user" where lower(email) = lower(${account})`),
            )
          ).rows[0]?.email
        : undefined;
      await say("sign-in.failed", null, known ? { email: known } : undefined);
    }
    // A session begins: with a password, a code after one, or the company's sign-in.
    const made = res.headers.getSetCookie().find((x) => /session_token=[^;]+/.test(x) && !/max-age=0/i.test(x));
    if (made && path !== "/get-session" && !before) {
      const email = await emailOf(new Headers({ cookie: made.split(";")[0]! }));
      if (email && path !== "/two-factor/enable") {
        const company = path.includes("callback");
        if (company) await fromDirectory(deps, email);
        await say("sign-in", email, company ? { by: "company" } : undefined);
      }
    }
    if (LOGGED[path] && res.ok) await say(LOGGED[path], before);
    if (path === "/two-factor/verify-totp" && res.ok && before) await say("two-step.on", before);
    return res;
  };
}

export function accountRoutes(deps: ApiDeps) {
  const api = new Hono<Env>();
  const admin = (c: Context<Env>) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin manages accounts");
  };
  const note = (c: Context<Env>, tx: Tx, action: string, target: string | null, detail?: Record<string, unknown>) =>
    logged(tx, {
      at: deps.now(),
      actor: c.get("actor").email,
      action,
      target,
      ...(deps.ip && { ip: ipOf(c, deps.ip) }),
      detail,
    });
  const find = async (tx: Tx, id: string) => {
    const [u] = (
      await tx.execute<{ id: string; email: string; role: string | null; banned: boolean | null }>(
        sql`select id, email, role, banned from auth."user" where id = ${id} for update`,
      )
    ).rows;
    if (!u) throw new ApiError(404, "no such account");
    return u;
  };

  api.get("/accounts", async (c) => {
    admin(c);
    const rows = await asSystem(deps.db, (tx) =>
      tx.execute<Account>(sql`
        select u.id, u.email, u.name, 'admin' = any(string_to_array(coalesce(u.role, ''), ',')) as admin, not coalesce(u.banned, false) as enabled, coalesce(u."twoFactorEnabled", false) as "twoStep",
          exists (select 1 from auth.account a where a."userId" = u.id and a."providerId" = 'credential') as password, exists (select 1 from auth.account a where a."userId" = u.id and a."providerId" = 'sso') as company,
          u."createdAt", greatest((select max(s."updatedAt") from auth.session s where s."userId" = u.id), (select max(l.at) from security_log l where l.actor = u.email and l.action = 'sign-in')) as "lastSeenAt",
          (select count(*)::int from auth.session s where s."userId" = u.id and s."expiresAt" > now()) as sessions,
          coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'role', m.role) order by w.name) from access m join workspaces w on w.id = m.workspace_id where m.user_id = u.id), '[]') as workspaces
        from auth."user" u order by u.email`),
    );
    return c.json(
      answer<{ accounts: Account[]; requireTwoStep: boolean }>({
        accounts: rows.rows,
        requireTwoStep: await twoStepRequired(deps.db),
      }),
    );
  });

  // B298: everyone who signs in with a password adds a second step before anything else.
  api.put("/accounts/require-two-step", async (c) => {
    admin(c);
    const { on } = await body(c.req.raw, z.object({ on: z.boolean() }));
    const a = c.get("actor");
    if (on) {
      const session = await deps.auth.api.getSession({ headers: c.req.raw.headers });
      // Whoever asks it of everyone has shown it works.
      if (
        (await asSystem(
          deps.db,
          async (tx) =>
            (
              await tx.execute(
                sql`select 1 from auth.account where "userId" = ${a.userId} and "providerId" = 'credential'`,
              )
            ).rows.length > 0,
        )) &&
        !(session?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled
      )
        throw new ApiError(409, "Turn on two-step sign-in for yourself first");
    }
    await asSystem(deps.db, async (tx) => {
      await tx
        .insert(instanceSettings)
        .values({ key: REQUIRE, value: on, updatedBy: a.email, updatedAt: deps.now() })
        .onConflictDoUpdate({
          target: instanceSettings.key,
          set: { value: on, updatedBy: a.email, updatedAt: deps.now() },
        });
      await note(c, tx, on ? "two-step.required" : "two-step.optional", null);
    });
    return c.json({ requireTwoStep: on });
  });

  // B299: an account made an admin or not, or turned off, which signs it out and stops its API keys.
  api.patch("/accounts/:id", async (c) => {
    admin(c);
    const b = await body(
      c.req.raw,
      z
        .object({ admin: z.boolean().optional(), enabled: z.boolean().optional() })
        .refine((x) => Object.keys(x).length > 0, "say what to change"),
    );
    if (c.req.param("id") === c.get("actor").userId)
      throw new ApiError(409, "Someone else has to change your own account");
    await asSystem(deps.db, async (tx) => {
      // Two admins who turn each other off at once take turns, so one of them stays.
      const me = c.get("actor").userId;
      const both = await tx.execute<{ id: string; role: string | null; banned: boolean | null }>(
        sql`select id, role, banned from auth."user" where id in (${me}, ${c.req.param("id")}) order by id for update`,
      );
      const mine = both.rows.find((r) => r.id === me);
      if (!mine || mine.banned || !isAdmin(mine.role))
        throw new ApiError(403, "only an instance admin manages accounts");
      const u = await find(tx, c.req.param("id"));
      if (b.admin !== undefined)
        await tx.execute(
          sql`update auth."user" set role = ${b.admin ? "admin" : "user"}, "updatedAt" = now() where id = ${u.id}`,
        );
      if (b.enabled !== undefined)
        await tx.execute(
          sql`update auth."user" set banned = ${!b.enabled}, "banReason" = ${b.enabled ? null : "turned off by an admin"}, "banExpires" = null, "updatedAt" = now() where id = ${u.id}`,
        );
      if (b.enabled === false || b.admin === false)
        await tx.execute(sql`delete from auth.session where "userId" = ${u.id}`);
      if (b.admin !== undefined) await note(c, tx, b.admin ? "account.admin" : "account.not-admin", u.email);
      if (b.enabled !== undefined) await note(c, tx, b.enabled ? "account.on" : "account.off", u.email);
    });
    return c.json(b);
  });

  api.post("/accounts/:id/sign-out", async (c) => {
    admin(c);
    await asSystem(deps.db, async (tx) => {
      const u = await find(tx, c.req.param("id"));
      await tx.execute(sql`delete from auth.session where "userId" = ${u.id}`);
      await note(c, tx, "account.sign-out", u.email);
    });
    return c.body(null, 204);
  });

  // For someone who lost their password or their phone. Shown once, and every session ends.
  api.post("/accounts/:id/reset", async (c) => {
    admin(c);
    const password = randomBytes(18).toString("base64url");
    const hash = await (await deps.auth.$context).password.hash(password);
    const email = await asSystem(deps.db, async (tx) => {
      const u = await find(tx, c.req.param("id"));
      const { rowCount } = await tx.execute(
        sql`update auth.account set password = ${hash}, "updatedAt" = now() where "userId" = ${u.id} and "providerId" = 'credential'`,
      );
      if (!rowCount) throw new ApiError(409, "They sign in through your company, which resets it there");
      await tx.execute(sql`delete from auth."twoFactor" where "userId" = ${u.id}`);
      await tx.execute(sql`update auth."user" set "twoFactorEnabled" = false, "updatedAt" = now() where id = ${u.id}`);
      await tx.execute(sql`delete from auth.session where "userId" = ${u.id}`);
      // Whoever was in their account may have made one.
      await tx.delete(apiKeys).where(eq(apiKeys.userId, u.id));
      await note(c, tx, "account.reset", u.email);
      return u.email;
    });
    return c.json({ email, password });
  });

  const PAGE = 100;
  api.get("/security-log", async (c) => {
    admin(c);
    const before = Number(c.req.query("before"));
    const rows = await asSystem(deps.db, (tx) =>
      tx
        .select()
        .from(securityLog)
        .where(Number.isSafeInteger(before) && before > 0 ? lt(securityLog.id, before) : undefined)
        .orderBy(desc(securityLog.id))
        .limit(PAGE),
    );
    return c.json(
      answer<{ entries: LogEntry[]; next: string | null }>({
        entries: rows,
        next: rows.length === PAGE ? String(rows.at(-1)!.id) : null,
      }),
    );
  });
  // B300: all of it, for the company's own records.
  api.get("/security-log.csv", async (c) => {
    admin(c);
    const rows = await asSystem(deps.db, (tx) =>
      tx.select().from(securityLog).orderBy(desc(securityLog.id)).limit(100_000),
    );
    return csv(
      c,
      "security-log",
      ["at", "who", "action", "about", "address", "detail"],
      rows.map((r) => [r.at.toISOString(), r.actor, r.action, r.target, r.ip, r.detail]),
    );
  });

  // B314: the logs sent on as they are written.
  api.get("/security-log/stream", async (c) => {
    admin(c);
    const [st] = (
      await asSystem(deps.db, (tx) =>
        tx.execute<{
          url: string;
          header: string | null;
          lastSentAt: string | null;
          lastError: string | null;
          waiting: number;
        }>(
          sql`select url, header, last_sent_at as "lastSentAt", last_error as "lastError", ((select count(*) from security_log l where l.id > s.security_id) + (select count(*) from audit_log a where a.id > s.audit_id))::int as waiting from log_stream s`,
        ),
      )
    ).rows;
    return c.json(
      answer<{ stream: LogStream | null }>({
        stream: st ? { ...st, lastSentAt: st.lastSentAt && new Date(st.lastSentAt).toISOString() } : null,
      }),
    );
  });
  api.put("/security-log/stream", async (c) => {
    admin(c);
    const b = await body(
      c.req.raw,
      z.object({
        url: z.url().max(2_000),
        header: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9-]{1,100}$/, "a header's name, such as Authorization")
          .nullable()
          .default(null),
        value: z
          .string()
          .trim()
          .max(4_000)
          .regex(/^[\x20-\x7e]*$/, "plain letters and digits")
          .nullable()
          .default(null),
      }),
    );
    // It holds who did what, from where. In the open only inside their own network.
    const to = new URL(b.url);
    const inside = !to.hostname.includes(".") || /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(to.hostname);
    if (to.protocol !== "https:" && !(to.protocol === "http:" && inside))
      throw new ApiError(400, "Use an https address. Only one inside your own network can do without");
    if (!!b.header !== !!b.value) throw new ApiError(400, "Give the header's name and its value, or neither");
    const now = deps.now();
    const who = c.get("actor").email;
    const tried = await sendLog(deps.fetch ?? fetch, b, [
      {
        id: "test",
        at: now.toISOString(),
        who,
        action: "log.test",
        about: null,
        address: null,
        workspace: null,
        detail: null,
      },
    ]);
    if (!tried.ok) throw new ApiError(422, `A test entry didn't get there, as ${tried.why}`);
    await asSystem(deps.db, async (tx) => {
      const set = {
        url: b.url,
        header: b.header,
        secret: b.value ? encryptSecrets(deps.secretKey, { value: b.value }) : null,
        lastError: null,
        tries: 0,
        nextAt: now,
        leasedUntil: null,
      };
      // From now on. What came before is in the download. A changed address goes on where the last was.
      await tx
        .insert(logStream)
        .values({
          ...set,
          securityId: sql`(select coalesce(max(id), 0) from security_log)`,
          auditId: sql`(select coalesce(max(id), 0) from audit_log)`,
        })
        .onConflictDoUpdate({ target: logStream.id, set });
      await note(c, tx, "log.stream", to.host);
    });
    return c.json({ ok: true });
  });
  api.delete("/security-log/stream", async (c) => {
    admin(c);
    await asSystem(deps.db, async (tx) => {
      const [had] = await tx.delete(logStream).returning({ url: logStream.url });
      if (had) await note(c, tx, "log.no-stream", new URL(had.url).host);
    });
    return c.body(null, 204);
  });
  return api;
}

// A cell a spreadsheet would run as a formula is kept as text.
export function csv(c: Context, name: string, head: string[], rows: unknown[][]): Response {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return c.body(`${[head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`, 200, {
    "content-type": "text/csv; charset=utf-8",
    "content-disposition": `attachment; filename="${name}.csv"`,
  });
}
