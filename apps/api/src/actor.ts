import { and, eq, sql } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { apiKeys, asSystem, hashSecret, inWorkspace, members } from "@olanva/db";
import { owesTwoStep } from "./accounts.js";
import { ApiError, type ApiDeps, type Env } from "./context.js";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

// Who is asking: an API key (Bearer fwk_...) or a console session.
export function actor(deps: ApiDeps) {
  return createMiddleware<Env>(async (c, next) => {
    const bearer = /^Bearer (fwk_\S+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (bearer) {
      const row = await asSystem(deps.db, async (tx) => {
        const [k] = await tx.select().from(apiKeys).where(eq(apiKeys.hash, hashSecret(bearer)));
        if (!k) return undefined;
        await tx.update(apiKeys).set({ lastUsedAt: deps.now() }).where(eq(apiKeys.id, k.id));
        const user = await tx.execute<{ email: string; role: string | null }>(sql`select email, role from auth."user" where id = ${k.userId} and not coalesce(banned, false)`);
        return { k, user: user.rows[0] };
      });
      if (!row?.user) throw new ApiError(401, "unknown API key");
      c.set("actor", { userId: row.k.userId, email: row.user.email, instanceAdmin: isAdmin(row.user.role), keyWorkspace: row.k.workspaceId });
      return next();
    }
    const session = await deps.auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new ApiError(401, "sign in first");
    // A cookie rides along on cross-site requests, so a change must come from the console's own origin.
    if (!SAFE.has(c.req.method) && c.req.header("origin") !== new URL(deps.publicUrl).origin) {
      throw new ApiError(403, "request did not come from the console");
    }
    // B298: until their second step is on, they can see who they are and nothing else.
    if (c.req.path !== "/api/v1/me" && (await owesTwoStep(deps.db, session.user))) throw new ApiError(403, "Turn on two-step sign-in to go on. Everyone here uses it", undefined, "two_step");
    c.set("actor", { userId: session.user.id, email: session.user.email, instanceAdmin: isAdmin(session.user.role) });
    return next();
  });
}

function isAdmin(role: string | null | undefined): boolean {
  return (role ?? "").split(",").includes("admin");
}

// Resolves :ws to the actor's membership. Not a member reads as not found.
export function workspace(deps: ApiDeps) {
  return createMiddleware<Env>(async (c, next) => {
    const ws = c.req.param("ws") ?? "";
    const a = c.get("actor");
    if (!/^[0-9a-f-]{36}$/.test(ws) || (a.keyWorkspace && a.keyWorkspace !== ws)) throw new ApiError(404, "no such workspace");
    const [m] = await asSystem(deps.db, (tx) => tx.select().from(members).where(and(eq(members.workspaceId, ws), eq(members.userId, a.userId))));
    if (!m) throw new ApiError(404, "no such workspace");
    c.set("member", { workspaceId: ws, role: m.role, approver: m.approver });
    c.set("ws", (fn) => inWorkspace(deps.db, ws, fn));
    return next();
  });
}
