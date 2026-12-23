// Who is asking, the workspaces they are in, and new ones.
import type { Me, Workspace } from "@olanva/api-types";
import { randomBytes } from "node:crypto";
import { access, asSystem, members, workspaceGroups, workspaces } from "@olanva/db";
import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { owesTwoStep } from "./accounts.js";
import { logged } from "./security-log.js";
import { body } from "./body.js";
import { answer, type ApiDeps, ApiError, type Env } from "./context.js";
import { CURRENCY } from "./money.js";
import { rulesFor } from "./rules.js";
import { partsIn, readSetup, useSetup } from "./setups.js";

export function workspaceRoutes(deps: ApiDeps) {
  const r = new Hono<Env>();
  r.get("/me", async (c) => {
    const a = c.get("actor");
    const session = a.keyWorkspace ? null : await deps.auth.api.getSession({ headers: c.req.raw.headers });
    // Whether they have a second step, and still have to add one (B298).
    return c.json(
      answer<Me>({
        email: a.email,
        instanceAdmin: a.instanceAdmin,
        mail: deps.mail ?? false,
        twoStep: session?.user.twoFactorEnabled ?? false,
        owesTwoStep: session ? await owesTwoStep(deps.db, session) : false,
      }),
    );
  });

  // B142: only the workspaces the user belongs to.
  r.get("/workspaces", async (c) => {
    const a = c.get("actor");
    const [rows, rules] = await asSystem(
      deps.db,
      async (tx) =>
        [
          await tx
            .select({
              id: workspaces.id,
              name: workspaces.name,
              kind: workspaces.kind,
              buyers: workspaces.buyers,
              currency: workspaces.currency,
              approvals: workspaces.approvals,
              role: access.role,
              approver: access.approver,
              group: workspaceGroups.name,
              groupId: workspaces.groupId,
            })
            .from(access)
            .innerJoin(workspaces, eq(workspaces.id, access.workspaceId))
            .leftJoin(workspaceGroups, eq(workspaceGroups.id, workspaces.groupId))
            .where(eq(access.userId, a.userId))
            .orderBy(asc(workspaces.name)),
          await rulesFor(tx),
        ] as const,
    );
    // rules: the least it may ask for, by its company (B312).
    return c.json(
      answer<{ workspaces: Workspace[] }>({
        workspaces: rows
          .filter((w) => !a.keyWorkspace || w.id === a.keyWorkspace)
          .map((w) => ({ ...w, rules: rules.get(w.id)! })),
      }),
    );
  });

  r.post("/workspaces", async (c) => {
    const a = c.get("actor");
    if (!a.instanceAdmin) throw new ApiError(403, "only an instance admin creates workspaces");
    // How it sells decides the numbers and words it opens with (B251).
    const { name, kind, buyers, currency, group, ...b } = await body(
      c.req.raw,
      z.object({
        setup: z.unknown().optional(),
        parts: partsIn,
        name: z.string().trim().min(1).max(100),
        kind: z.enum(["shop", "leads", "both"]).default("shop"),
        buyers: z.enum(["people", "companies", "both"]).default("people"),
        currency: CURRENCY.optional(),
        group: z.uuid().optional(),
      }),
    );
    // B292: started from another client's setup. A file that can't be read makes nothing.
    const setup = b.setup === undefined ? undefined : readSetup(b.setup);
    const { left, ...ws } = await asSystem(deps.db, async (tx) => {
      if (group && !(await tx.$count(workspaceGroups, eq(workspaceGroups.id, group))))
        throw new ApiError(404, "no such group");
      const [w] = await tx
        .insert(workspaces)
        .values({ name, kind, buyers, ...(currency && { currency }), ...(group && { groupId: group }) })
        .returning();
      await tx.insert(members).values({ workspaceId: w!.id, userId: a.userId, role: "owner" });
      await logged(tx, { at: deps.now(), actor: a.email, action: "workspace.add", target: name });
      return { ...w!, left: setup ? await useSetup(deps, tx, w!.id, a, setup, b.parts) : [] };
    });
    return c.json({ workspace: ws, left }, 201);
  });

  // Instance admins add users. The password is shown once.
  r.post("/users", async (c) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin adds users");
    const b = await body(c.req.raw, z.object({ email: z.email(), name: z.string().trim().min(1).max(100) }));
    const password = randomBytes(18).toString("base64url");
    // Forward the headers so Better Auth checks the session itself.
    const r = await deps.auth.api.createUser({
      body: { ...b, password, role: "user", data: { emailVerified: true } },
      headers: c.req.raw.headers,
    });
    await asSystem(deps.db, (tx) =>
      logged(tx, { at: deps.now(), actor: c.get("actor").email, action: "account.add", target: r.user.email }),
    );
    return c.json({ user: { id: r.user.id, email: r.user.email }, password }, 201);
  });
  return r;
}
