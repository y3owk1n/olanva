import { asc, eq, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Config, ConfigIssue } from "@olanva/config";
import { asSystem, instanceSettings, workspaceGroups, workspaces, type Rules, type Tx } from "@olanva/db";
import { logged } from "./security-log.js";
import { body } from "./body.js";
import { ApiError, type ApiDeps, type Env } from "./context.js";
import { published } from "./published.js";

// B312: what a company asks of every workspace, or of a group's. Where both say something, the
// stricter counts, and a workspace may always be stricter itself.

const KEY = "rules";
const STRICT = ["off", "protected", "all"] as const;
export const stricter = (a: Rules["approvals"], b: Rules["approvals"]): Rules["approvals"] =>
  STRICT.indexOf(a) >= STRICT.indexOf(b) ? a : b;
const NONE: Rules = { approvals: "off", consent: false };
const read = (v: unknown): Rules => ({ ...NONE, ...(v as Partial<Rules> | undefined) });

const everywhere = async (tx: Tx) =>
  read(
    (await tx.select({ value: instanceSettings.value }).from(instanceSettings).where(eq(instanceSettings.key, KEY)))[0]
      ?.value,
  );

// The rules on each of some workspaces, and on all of them when none are named.
export async function rulesFor(tx: Tx, ws?: string): Promise<Map<string, Rules>> {
  const all = await everywhere(tx);
  const rows = await tx
    .select({ id: workspaces.id, rules: workspaceGroups.rules })
    .from(workspaces)
    .leftJoin(workspaceGroups, eq(workspaceGroups.id, workspaces.groupId))
    .where(ws ? eq(workspaces.id, ws) : undefined);
  return new Map(
    rows.map((r) => [
      r.id,
      { approvals: stricter(all.approvals, read(r.rules).approvals), consent: all.consent || read(r.rules).consent },
    ]),
  );
}

// What sends whatever the visitor said: a tool that needs no yes, or a site with no banner that says
// yes for everyone. A warehouse is the company's own. title is null for the second.
export type Unasked = { item: string; title: string | null };
export function unasked(deps: ApiDeps, config: Config, only: (item: string) => boolean = () => true): Unasked[] {
  const a = config.consent?.adapter;
  const forAll = a?.adapter === "none" && a.granted.some((p) => p !== "necessary");
  return [
    ...(forAll ? [{ item: "consent", title: null }] : []),
    ...Object.entries(config.destinations)
      .filter(
        ([, d]) =>
          d.enabled && !d.purposes.some((p) => p !== "necessary") && deps.catalogue[d.module]?.category !== "warehouse",
      )
      .map(([name, d]) => ({ item: `destinations.${name}`, title: deps.catalogue[d.module]?.title ?? d.module })),
  ].filter((x) => only(x.item));
}
export const asks = (found: Unasked[]): ConfigIssue[] =>
  found.map((x) =>
    x.title === null
      ? {
          path: "consent.adapter",
          message: "your company asks that visitors say yes themselves. Connect your consent banner under Consent",
        }
      : {
          path: `${x.item}.purposes`,
          message: `your company asks that ${x.title} waits for the visitor's yes. Tick what it needs`,
        },
  );

export function ruleRoutes(deps: ApiDeps) {
  const api = new Hono<Env>();
  const admin = (c: Context<Env>) => {
    if (!c.get("actor").instanceAdmin) throw new ApiError(403, "only an instance admin sets rules");
  };
  const RULES = z.object({ approvals: z.enum(STRICT), consent: z.boolean() });
  // What is live now that wouldn't pass, and where nobody could approve. A rule changes nothing that
  // is live, so this is what is left to put right.
  const behind = async (tx: Tx, group: string | null) => {
    const list = await tx
      .select({
        id: workspaces.id,
        name: workspaces.name,
        approvers: sql<number>`(select count(*)::int from access a where a.workspace_id = ${workspaces.id} and a.approver and a.role in ('owner', 'marketer'))`,
      })
      .from(workspaces)
      .where(group ? eq(workspaces.groupId, group) : undefined)
      .orderBy(asc(workspaces.name));
    const out = [];
    for (const w of list)
      out.push({
        id: w.id,
        name: w.name,
        tools: unasked(deps, (await published(tx, w.id)).config).map(
          (t) => t.title ?? "every tool, saying yes for everyone",
        ),
        approvers: w.approvers,
      });
    return out.filter((w) => w.tools.length || !w.approvers);
  };
  const find = async (c: Context<Env>, tx: Tx) => {
    const id = c.req.param("id") ?? "";
    const [g] = /^[0-9a-f-]{36}$/.test(id)
      ? await tx.select().from(workspaceGroups).where(eq(workspaceGroups.id, id)).for("update")
      : [];
    if (!g) throw new ApiError(404, "no such group");
    return g;
  };
  api.get("/rules", async (c) => {
    admin(c);
    return c.json(
      await asSystem(deps.db, async (tx) => ({ rules: await everywhere(tx), behind: await behind(tx, null) })),
    );
  });
  api.put("/rules", async (c) => {
    admin(c);
    const b = await body(c.req.raw, RULES);
    const by = { value: b, updatedBy: c.get("actor").email, updatedAt: deps.now() };
    await asSystem(deps.db, async (tx) => {
      await tx
        .insert(instanceSettings)
        .values({ key: KEY, ...by })
        .onConflictDoUpdate({ target: instanceSettings.key, set: by });
      await logged(tx, { at: deps.now(), actor: c.get("actor").email, action: "rules.set", detail: b });
    });
    return c.json({ rules: b });
  });
  api.get("/groups/:id/rules", async (c) => {
    admin(c);
    return c.json(
      await asSystem(deps.db, async (tx) => {
        const g = await find(c, tx);
        return { rules: read(g.rules), everywhere: await everywhere(tx), behind: await behind(tx, g.id) };
      }),
    );
  });
  api.put("/groups/:id/rules", async (c) => {
    admin(c);
    const b = await body(c.req.raw, RULES);
    await asSystem(deps.db, async (tx) => {
      const g = await find(c, tx);
      await tx.update(workspaceGroups).set({ rules: b }).where(eq(workspaceGroups.id, g.id));
      await logged(tx, { at: deps.now(), actor: c.get("actor").email, action: "rules.set", target: g.name, detail: b });
    });
    return c.json({ rules: b });
  });
  return api;
}
