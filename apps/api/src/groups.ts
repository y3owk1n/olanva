import type { Group, Role } from "@olanva/api-types";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { asSystem, groupDirectory, groupMembers, ROLES, workspaceGroups, workspaces, type Tx } from "@olanva/db";
import { csv } from "./accounts.js";
import { logged } from "./security-log.js";
import { body } from "./body.js";
import { answer, ApiError, type ApiDeps, type Env } from "./context.js";

// B308: when access ends, as someone gave it. Already over is a slip.
export function ends(until: string | null, now: Date): Date | null {
  if (!until) return null;
  const at = new Date(until);
  if (at <= now) throw new ApiError(400, "That day is over. Pick a later one, or remove them");
  return at;
}

// Every workspace keeps an owner whose access doesn't end, their own or through its group. One the
// company's directory gives doesn't count, as it can take them away without asking.
export async function hasOwner(tx: Tx, ids: string[]): Promise<void> {
  if (!ids.length) return;
  // Two changes at once take turns, so the second sees what the first did.
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(inArray(workspaces.id, ids))
    .orderBy(asc(workspaces.id))
    .for("no key update");
  const left = await tx
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(
      and(
        inArray(workspaces.id, ids),
        sql`not exists (select 1 from access a where a.workspace_id = ${workspaces.id} and a.role = 'owner' and a.until is null and not a.by_directory)`,
      ),
    )
    .orderBy(asc(workspaces.name));
  if (left.length)
    throw new ApiError(
      409,
      ids.length === 1
        ? "a workspace needs at least one owner, with no end date"
        : `${left.map((w) => w.name).join(", ")} would have no owner. Give ${left.length === 1 ? "it" : "each"} one first`,
    );
}

// B306: a group's people are in each of its workspaces. An admin makes groups and says what is in
// them. A group's owners look after its people.
export function groupRoutes(deps: ApiDeps) {
  const api = new Hono<Env>();
  const admin = (c: Context<Env>) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin changes groups");
  };
  const note = (c: Context<Env>, tx: Tx, action: string, target: string, detail?: Record<string, unknown>) =>
    logged(tx, { at: deps.now(), actor: c.get("actor").email, action, target, detail });
  // Held, so two changes at once can't leave a workspace with no owner.
  const find = async (c: Context<Env>, tx: Tx) => {
    const id = c.req.param("id") ?? "";
    const [g] = /^[0-9a-f-]{36}$/.test(id)
      ? await tx.select().from(workspaceGroups).where(eq(workspaceGroups.id, id)).for("update")
      : [];
    const a = c.get("actor");
    const [mine] =
      g && !a.instanceAdmin && !a.keyWorkspace
        ? await tx
            .select()
            .from(groupMembers)
            .where(
              and(
                eq(groupMembers.groupId, g.id),
                eq(groupMembers.userId, a.userId),
                eq(groupMembers.role, "owner"),
                sql`(${groupMembers.until} is null or ${groupMembers.until} > now())`,
              ),
            )
        : [];
    // Not theirs to look after reads as not found.
    if (!g || !(a.instanceAdmin || mine)) throw new ApiError(404, "no such group");
    return g;
  };
  const inside = async (tx: Tx, id: string) =>
    (await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.groupId, id))).map((w) => w.id);

  // The groups they look after, and for an admin the workspaces in none.
  api.get("/groups", async (c) => {
    const a = c.get("actor");
    const out = await asSystem(deps.db, async (tx) => {
      const mine = a.instanceAdmin
        ? undefined
        : inArray(
            workspaceGroups.id,
            a.keyWorkspace
              ? []
              : (
                  await tx
                    .select({ id: groupMembers.groupId })
                    .from(groupMembers)
                    .where(
                      and(
                        eq(groupMembers.userId, a.userId),
                        eq(groupMembers.role, "owner"),
                        sql`(${groupMembers.until} is null or ${groupMembers.until} > now())`,
                      ),
                    )
                ).map((g) => g.id),
          );
      const groups = await tx
        .select({ id: workspaceGroups.id, name: workspaceGroups.name })
        .from(workspaceGroups)
        .where(mine)
        .orderBy(asc(workspaceGroups.name));
      const all =
        groups.length || a.instanceAdmin
          ? await tx
              .select({ id: workspaces.id, name: workspaces.name, groupId: workspaces.groupId })
              .from(workspaces)
              .orderBy(asc(workspaces.name))
          : [];
      const people = groups.length
        ? (
            await tx.execute<{
              groupId: string;
              userId: string;
              email: string;
              name: string;
              role: Role;
              approver: boolean;
              until: string | null;
            }>(
              sql`select m.group_id as "groupId", m.user_id as "userId", u.email, u.name, m.role, m.approver, m.until from group_members m join auth."user" u on u.id = m.user_id order by u.email`,
            )
          ).rows
        : [];
      const rules = groups.length ? await tx.select().from(groupDirectory).orderBy(asc(groupDirectory.name)) : [];
      const bare = (w: { id: string; name: string }) => ({ id: w.id, name: w.name });
      return {
        groups: groups.map((g) => ({
          ...g,
          workspaces: all.filter((w) => w.groupId === g.id).map(bare),
          people: people
            .filter((p) => p.groupId === g.id)
            .map(({ groupId: _, ...p }) => ({ ...p, until: p.until && new Date(p.until).toISOString() })),
          directory: rules.filter((x) => x.groupId === g.id).map(({ groupId: _, ...x }) => x),
        })),
        // Whether people sign in through a company, so its directory can say who is in what.
        company: deps.sso?.name ?? null,
        ...(a.instanceAdmin && { loose: all.filter((w) => !w.groupId).map(bare) }),
      };
    });
    return c.json(answer<{ groups: Group[]; company: string | null; loose?: { id: string; name: string }[] }>(out));
  });
  const NAME = z.object({ name: z.string().trim().min(1).max(100) });
  api.post("/groups", async (c) => {
    admin(c);
    const { name } = await body(c.req.raw, NAME);
    const [g] = await asSystem(deps.db, async (tx) => {
      await note(c, tx, "group.add", name);
      return tx.insert(workspaceGroups).values({ name }).returning();
    });
    return c.json({ group: { id: g!.id, name } }, 201);
  });
  api.patch("/groups/:id", async (c) => {
    admin(c);
    const { name } = await body(c.req.raw, NAME);
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      await tx.update(workspaceGroups).set({ name }).where(eq(workspaceGroups.id, g.id));
      await note(c, tx, "group.rename", name, { was: g.name });
    });
    return c.json({ name });
  });
  // Its workspaces stay, in no group. Whoever was in them only through it is out.
  api.delete("/groups/:id", async (c) => {
    admin(c);
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      const ids = await inside(tx, g.id);
      await tx.delete(workspaceGroups).where(eq(workspaceGroups.id, g.id));
      await hasOwner(tx, ids);
      await note(c, tx, "group.remove", g.name);
    });
    return c.body(null, 204);
  });

  const move = (into: boolean) => async (c: Context<Env>) => {
    admin(c);
    const ws = c.req.param("ws") ?? "";
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      const [w] = /^[0-9a-f-]{36}$/.test(ws)
        ? await tx
            .update(workspaces)
            .set({ groupId: into ? g.id : null })
            .where(and(eq(workspaces.id, ws), into ? undefined : eq(workspaces.groupId, g.id)))
            .returning({ id: workspaces.id, name: workspaces.name })
        : [];
      if (!w) throw new ApiError(404, "no such workspace");
      await hasOwner(tx, [w.id]);
      await note(c, tx, into ? "group.workspace" : "group.no-workspace", g.name, { workspace: w.name });
    });
    return c.body(null, 204);
  };
  api.put("/groups/:id/workspaces/:ws", move(true));
  api.delete("/groups/:id/workspaces/:ws", move(false));

  api.put("/groups/:id/people", async (c) => {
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
    const approver = b.approver && (b.role === "owner" || b.role === "marketer");
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      const [u] = (
        await tx.execute<{ id: string; email: string }>(
          sql`select id, email from auth."user" where lower(email) = lower(${b.email})`,
        )
      ).rows;
      if (!u) throw new ApiError(404, `no user with the email ${b.email}. An instance admin adds users first`);
      const set = { role: b.role, approver, until };
      await tx
        .insert(groupMembers)
        .values({ groupId: g.id, userId: u.id, ...set })
        .onConflictDoUpdate({ target: [groupMembers.groupId, groupMembers.userId], set });
      await hasOwner(tx, await inside(tx, g.id));
      await note(c, tx, "group.person", g.name, { email: u.email, role: b.role, ...(until && { until }) });
    });
    return c.json({ role: b.role, approver, until });
  });
  api.delete("/groups/:id/people/:user", async (c) => {
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      const user = c.req.param("user");
      const [u] = (await tx.execute<{ email: string }>(sql`select email from auth."user" where id = ${user}`)).rows;
      await tx.delete(groupMembers).where(and(eq(groupMembers.groupId, g.id), eq(groupMembers.userId, user)));
      await hasOwner(tx, await inside(tx, g.id));
      await note(c, tx, "group.no-person", g.name, { email: u?.email });
    });
    return c.body(null, 204);
  });

  // B310: everyone in one of the company directory's groups, by its name there.
  api.put("/groups/:id/directory", async (c) => {
    const b = await body(
      c.req.raw,
      z.object({ name: z.string().trim().min(1).max(300), role: z.enum(ROLES), approver: z.boolean().default(false) }),
    );
    const set = { role: b.role, approver: b.approver && (b.role === "owner" || b.role === "marketer") };
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      await tx
        .insert(groupDirectory)
        .values({ groupId: g.id, name: b.name, ...set })
        .onConflictDoUpdate({ target: [groupDirectory.groupId, groupDirectory.name], set });
      await note(c, tx, "group.directory", g.name, { directory: b.name, role: b.role });
    });
    return c.json({ name: b.name, ...set });
  });
  // The name can hold a slash, so it isn't in the path.
  api.delete("/groups/:id/directory", async (c) => {
    const name = c.req.query("name") ?? "";
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      await tx.delete(groupDirectory).where(and(eq(groupDirectory.groupId, g.id), eq(groupDirectory.name, name)));
      await note(c, tx, "group.no-directory", g.name, { directory: name });
    });
    return c.body(null, 204);
  });

  // B309: everyone and everything they can open, for a company's yearly look at who still should.
  api.get("/accounts/access.csv", async (c) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin sees everyone's access");
    const rows = await asSystem(deps.db, (tx) =>
      tx.execute<{
        email: string;
        name: string;
        admin: boolean;
        enabled: boolean;
        two: boolean;
        last: string | null;
        workspace: string | null;
        role: string | null;
        approver: boolean | null;
        through: string | null;
        until: string | null;
      }>(sql`
        select u.email, u.name, 'admin' = any(string_to_array(coalesce(u.role, ''), ',')) as admin, not coalesce(u.banned, false) as enabled, coalesce(u."twoFactorEnabled", false) as two,
          greatest((select max(s."updatedAt") from auth.session s where s."userId" = u.id), (select max(l.at) from security_log l where l.actor = u.email and l.action = 'sign-in')) as last,
          w.name as workspace, a.role, a.approver, g.name || case when a.by_directory then ', by the directory' else '' end as through, a.until
        from auth."user" u left join access a on a.user_id = u.id left join workspaces w on w.id = a.workspace_id left join workspace_groups g on g.id = a.group_id order by u.email, w.name`),
    );
    const yes = (b: boolean | null) => (b === null ? "" : b ? "yes" : "no");
    const day = (at: string | null) => (at ? new Date(at).toISOString().slice(0, 10) : "");
    await asSystem(deps.db, (tx) =>
      logged(tx, { at: deps.now(), actor: c.get("actor").email, action: "access.download" }),
    );
    return csv(
      c,
      "access",
      [
        "person",
        "name",
        "can sign in",
        "admin",
        "second step",
        "last here",
        "workspace",
        "role",
        "approver",
        "through",
        "ends",
      ],
      rows.rows.map((r) => [
        r.email,
        r.name,
        yes(r.enabled),
        yes(r.admin),
        yes(r.two),
        day(r.last),
        r.workspace,
        r.role,
        yes(r.approver),
        r.through ?? (r.workspace ? "their own" : ""),
        day(r.until),
      ]),
    );
  });
  return api;
}
