// Who may use a workspace.
import type { MemberRow, Role } from "@olanva/api-types";
import { ROLES, access, members, workspaceGroups } from "@olanva/db";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, type ApiDeps, ApiError, type Env, need } from "./context.js";
import { ends, hasOwner } from "./groups.js";

export function memberRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/members", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx.execute<{
        user_id: string;
        email: string;
        name: string;
        role: Role;
        approver: boolean;
        until: string | null;
        group: string | null;
        directory: boolean;
      }>(
        sql`select m.user_id, u.email, u.name, m.role, m.approver, case when not m.by_directory then m.until end as until, m.by_directory as directory, g.name as "group" from access m join auth."user" u on u.id = m.user_id left join workspace_groups g on g.id = m.group_id where m.workspace_id = ${c.get("member").workspaceId} order by u.email`,
      ),
    );
    return c.json(
      answer<{ members: MemberRow[] }>({
        members: rows.rows.map((r) => ({
          userId: r.user_id,
          email: r.email,
          name: r.name,
          role: r.role,
          approver: r.approver,
          until: r.until && new Date(r.until).toISOString(),
          group: r.group,
          directory: r.directory,
        })),
      }),
    );
  });

  w.put("/members", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z.object({
        email: z.email(),
        role: z.enum(ROLES),
        approver: z.boolean().default(false),
        until: z.iso.datetime({ offset: true }).nullable().default(null),
      }),
    );
    const until = ends(b.until, deps.now());
    const found = await c.get("ws")((tx) =>
      tx.execute<{ id: string }>(sql`select id from auth."user" where lower(email) = lower(${b.email})`),
    );
    const userId = found.rows[0]?.id;
    if (!userId) throw new ApiError(404, `no user with the email ${b.email}. An instance admin adds users first`);
    const approver = b.approver && (b.role === "owner" || b.role === "marketer");
    await c.get("ws")(async (tx) => {
      // A group's owner is one in all of it, so a role here would do nothing.
      const [through] = await tx
        .select({ name: workspaceGroups.name })
        .from(access)
        .innerJoin(workspaceGroups, eq(workspaceGroups.id, access.groupId))
        .where(and(eq(access.workspaceId, m.workspaceId), eq(access.userId, userId), eq(access.role, "owner")));
      if (through) throw new ApiError(409, `${b.email} is an owner through ${through.name}. Change it there`);
      await tx
        .insert(members)
        .values({ workspaceId: m.workspaceId, userId, role: b.role, approver, until })
        .onConflictDoUpdate({ target: [members.workspaceId, members.userId], set: { role: b.role, approver, until } });
      await hasOwner(tx, [m.workspaceId]);
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "member.set", b.email, {
        role: b.role,
        approver,
        ...(until && { until }),
      });
    });
    return c.json({ userId, role: b.role, approver, until });
  });

  w.delete("/members/:userId", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    await c.get("ws")(async (tx) => {
      const [gone] = await tx
        .delete(members)
        .where(and(eq(members.workspaceId, m.workspaceId), eq(members.userId, c.req.param("userId"))))
        .returning({ id: members.userId });
      if (!gone) return;
      await hasOwner(tx, [m.workspaceId]);
      const who = await tx.execute<{ email: string }>(sql`select email from auth."user" where id = ${gone.id}`);
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "member.remove", who.rows[0]?.email ?? null);
    });
    return c.body(null, 204);
  });
  return w;
}
