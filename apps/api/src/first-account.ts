import type { SignInWays } from "@olanva/api-types";
import { isFirstCode, noAccounts } from "@olanva/auth";
import { PRIVATE_RANGES } from "@olanva/cookies";
import { asSystem } from "@olanva/db";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { body } from "./body.js";
import { answer, ApiError, type ApiDeps, type Env } from "./context.js";
import { counted, ipOf, tries } from "./guard.js";
import { logged } from "./security-log.js";

// What someone who hasn't signed in may do: see the ways in, and make the first account (B384).
export function firstAccount(deps: ApiDeps) {
  const api = new Hono<Env>();
  const guard = tries(deps.db, deps.now);
  const company = !!deps.sso?.only;

  api.get("/sign-in", async (c) =>
    c.json(
      answer<SignInWays>({
        password: !company,
        company: deps.sso?.name ?? null,
        first: await noAccounts(deps.db.$client),
      }),
    ),
  );

  api.post("/first-account", async (c) => {
    // A page on another site can send a form, never this.
    if (!/^application\/json\b/i.test(c.req.header("content-type") ?? "")) throw new ApiError(400, "send it as JSON");
    const from = ipOf(c, deps.ip ?? { trusted: PRIVATE_RANGES });
    const b = await body(
      c.req.raw,
      z.object({
        code: z.string().max(100),
        email: z.email("this isn't an email address"),
        // None where people sign in through their company only.
        password: company ? z.undefined() : z.string().min(12, "at least 12 characters").max(128),
      }),
    );
    const by = counted.first(from);
    const wait = await guard.take(by);
    if (wait)
      throw new ApiError(429, `Too many tries. Wait ${wait} ${wait === 1 ? "minute" : "minutes"}, then try again`);
    if (!isFirstCode(deps.auth.options.secret, b.code))
      throw new ApiError(403, "That isn't the code. It is in the server's logs");
    await asSystem(deps.db, async (tx) => {
      // One at a time, so two people with the code don't both become the first.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('olanva first account'))`);
      if (!(await noAccounts(deps.db.$client)))
        throw new ApiError(409, "Someone has made the first account. Ask them to add you");
      const { user } = await deps.auth.api.createUser({
        body: {
          email: b.email,
          password: b.password ?? randomBytes(18).toString("base64url"),
          name: b.email.split("@")[0]!,
          role: "admin",
          data: { emailVerified: true },
        },
      });
      await logged(tx, { at: deps.now(), actor: user.email, action: "account.add", target: user.email, ip: from });
    });
    await guard.right(by);
    return c.json({}, 201);
  });
  return api;
}
