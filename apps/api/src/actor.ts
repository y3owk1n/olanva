import { and, eq, sql } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { access, apiKeys, asSystem, hashSecret, inWorkspace } from "@olanva/db";
import { COMPANY } from "@olanva/auth";
import { owesTwoStep } from "./accounts.js";
import { lasts } from "./directory.js";
import { ApiError, type Actor, type ApiDeps, type Env } from "./context.js";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
const REPORTS = new Set([
  "performance",
  "breakdown",
  "returning",
  "heard",
  "helped",
  "worth",
  "times",
  "here",
  "notes",
  "journeys",
  "spend",
  "event-names",
  "landing-pages",
  "page-tests",
  "goals",
  "filters",
]);

// Who is asking: an API key (Bearer fwk_...) or a console session.
export async function who(
  deps: ApiDeps,
  headers: Headers,
): Promise<{ actor: Actor; session?: NonNullable<Awaited<ReturnType<ApiDeps["auth"]["api"]["getSession"]>>> }> {
  const bearer = /^Bearer (fwk_\S+)$/.exec(headers.get("authorization") ?? "")?.[1];
  if (bearer) {
    const row = await asSystem(deps.db, async (tx) => {
      const [k] = await tx
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.hash, hashSecret(bearer)));
      if (!k) return undefined;
      await tx.update(apiKeys).set({ lastUsedAt: deps.now() }).where(eq(apiKeys.id, k.id));
      const user = await tx.execute<{ email: string }>(
        sql`select email from auth."user" where id = ${k.userId} and not coalesce(banned, false)`,
      );
      return { k, user: user.rows[0] };
    });
    if (!row?.user) throw new ApiError(401, "unknown API key");
    // A key is for its workspace. What an admin may do to the whole install, only they do, signed in.
    return {
      actor: {
        userId: row.k.userId,
        email: row.user.email,
        instanceAdmin: false,
        keyWorkspace: row.k.workspaceId,
        ...(row.k.reports && { keyReports: true as const }),
      },
    };
  }
  const session = await deps.auth.api.getSession({ headers });
  if (!session) throw new ApiError(401, "sign in first");
  if (session.session.via === COMPANY && deps.now().getTime() - session.session.createdAt.getTime() > lasts(deps))
    throw new ApiError(401, "sign in through your company again");
  return {
    actor: { userId: session.user.id, email: session.user.email, instanceAdmin: isAdmin(session.user.role) },
    session,
  };
}

export function actor(deps: ApiDeps) {
  return createMiddleware<Env>(async (c, next) => {
    const { actor: a, session } = await who(deps, c.req.raw.headers);
    c.set("actor", a);
    if (a.keyReports && !c.req.path.startsWith("/api/v1/w/")) throw new ApiError(403, "This key sees the reports only");
    if (!session) return next();
    // A cookie rides along on cross-site requests, so a change must come from the console's own origin.
    if (!SAFE.has(c.req.method) && c.req.header("origin") !== new URL(deps.publicUrl).origin) {
      throw new ApiError(403, "request did not come from the console");
    }
    // B298: until their second step is on, they can see who they are and nothing else.
    if (c.req.path !== "/api/v1/me" && (await owesTwoStep(deps.db, session)))
      throw new ApiError(403, "Turn on two-step sign-in to go on. Everyone here uses it", undefined, "two_step");
    return next();
  });
}

function isAdmin(role: string | null | undefined): boolean {
  return (role ?? "").split(",").includes("admin");
}

// For an answer that goes on for as long as it is watched: whether the one watching still may.
export async function stillIn(deps: ApiDeps, headers: Headers, ws: string): Promise<boolean> {
  const found = await who(deps, headers).catch((err) => {
    if (err instanceof ApiError) return undefined;
    throw err;
  });
  if (!found || (found.actor.keyWorkspace && found.actor.keyWorkspace !== ws)) return false;
  return (
    (
      await asSystem(deps.db, (tx) =>
        tx
          .select({ id: access.userId })
          .from(access)
          .where(and(eq(access.workspaceId, ws), eq(access.userId, found.actor.userId))),
      )
    ).length > 0
  );
}

// Resolves :ws to the actor's membership. Not a member reads as not found.
export function workspace(deps: ApiDeps) {
  return createMiddleware<Env>(async (c, next) => {
    const ws = c.req.param("ws") ?? "";
    const a = c.get("actor");
    if (!/^[0-9a-f-]{36}$/.test(ws) || (a.keyWorkspace && a.keyWorkspace !== ws))
      throw new ApiError(404, "no such workspace");
    const [m] = await asSystem(deps.db, (tx) =>
      tx
        .select()
        .from(access)
        .where(and(eq(access.workspaceId, ws), eq(access.userId, a.userId))),
    );
    if (!m) throw new ApiError(404, "no such workspace");
    const role = a.keyReports ? "reports" : m.role;
    // B307: refused all but the reports here, so a page added later shows nobody by mistake.
    if (role === "reports" && !(SAFE.has(c.req.method) && REPORTS.has(c.req.path.split("/").slice(5).join("/"))))
      throw new ApiError(403, "Your role here sees the reports only");
    c.set("member", { workspaceId: ws, role, approver: m.approver && !a.keyReports });
    c.set("ws", (fn) => inWorkspace(deps.db, ws, fn));
    return next();
  });
}
