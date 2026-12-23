import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  applyItems,
  configSchema,
  credentialIssues,
  diff,
  EMPTY_CONFIG,
  isProtected,
  itemHash,
  items,
  purchasesFor,
  unfinished,
  validateConfig,
  type Config,
  type ConfigIssue,
} from "@olanva/config";
import { access, approvals, configVersions, connections, drafts, sources, workspaces, type Tx } from "@olanva/db";
import { audit } from "./audit.js";
import { keptFrom, notHere } from "./availability.js";
import { asks, rulesFor, stricter, unasked } from "./rules.js";
import { ApiError, type Actor, type ApiDeps } from "./context.js";

type Published = { version: number; config: Config };

export async function published(tx: Tx, ws: string): Promise<Published> {
  const [v] = await tx
    .select()
    .from(configVersions)
    .where(eq(configVersions.workspaceId, ws))
    .orderBy(desc(configVersions.version))
    .limit(1);
  return v ? { version: v.version, config: configSchema.parse(v.body) } : { version: 0, config: EMPTY_CONFIG };
}

export async function versionConfig(tx: Tx, ws: string, version: number): Promise<Config | undefined> {
  if (version === 0) return EMPTY_CONFIG;
  const [v] = await tx
    .select()
    .from(configVersions)
    .where(and(eq(configVersions.workspaceId, ws), eq(configVersions.version, version)));
  return v ? configSchema.parse(v.body) : undefined;
}

async function emails(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const r = await tx.execute<{ id: string; email: string }>(
    sql`select id, email from auth."user" where id in ${sql`(${sql.join(
      ids.map((i) => sql`${i}`),
      sql`, `,
    )})`}`,
  );
  return new Map(r.rows.map((u) => [u.id, u.email]));
}

// The draft as the console shows it: each changed item with its hash, author and approvals.
export async function draftView(deps: ApiDeps, tx: Tx, ws: string) {
  const pub = await published(tx, ws);
  const [d] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws));
  const [w] = await tx
    .select({ approvals: workspaces.approvals, draftRevision: workspaces.draftRevision })
    .from(workspaces)
    .where(eq(workspaces.id, ws));
  w!.approvals = stricter(w!.approvals, (await rulesFor(tx, ws)).get(ws)!.approvals);
  if (!d)
    return {
      revision: w!.draftRevision,
      baseVersion: pub.version,
      published: pub.version,
      rebaseNeeded: false,
      approvals: w!.approvals,
      config: pub.config,
      changes: [],
      unfinished: {},
      warnings: warnings(deps, pub.config),
    };
  const config = configSchema.parse(d.body);
  const base = (await versionConfig(tx, ws, d.baseVersion)) ?? pub.config;
  const di = items(config);
  const rows = await tx.select().from(approvals).where(eq(approvals.workspaceId, ws));
  const bi = items(base);
  // A destination is shown with its connection's secret hints, so a new secret reads as one.
  const named = [...bi.values(), ...di.values()]
    .map((v) => (v as { connection?: string } | undefined)?.connection)
    .filter((x): x is string => !!x);
  const hints = new Map(
    named.length
      ? (
          await tx
            .select({ name: connections.name, hints: connections.hints })
            .from(connections)
            .where(
              and(eq(connections.workspaceId, ws), inArray(connections.name, named), isNull(connections.deletedAt)),
            )
        ).map((r) => [r.name, r.hints as Record<string, string>])
      : [],
  );
  const shown = (v: unknown) => {
    const conn = (v as { connection?: string } | undefined)?.connection;
    const h = conn ? hints.get(conn) : undefined;
    return h
      ? { ...(v as object), secrets: Object.fromEntries(Object.entries(h).map(([k, x]) => [k, `ends in ${x}`])) }
      : (v ?? null);
  };
  const changes = diff(base, config).map((c) => {
    const hash = itemHash(c.item, di.get(c.item));
    const editors = d.authors[c.item] ?? [];
    // What the approver reviews (D23): the item as published and as it would be.
    return {
      ...c,
      before: shown(bi.get(c.item)),
      after: shown(di.get(c.item)),
      hash,
      editors,
      protected: isProtected(c.item, [pub.config, config], deps.catalogue),
      approvedBy: rows.filter((a) => a.items[c.item] === hash && !editors.includes(a.approver)).map((a) => a.approver),
    };
  });
  // B227: who may approve, so an author waiting on no one is told.
  const may =
    w!.approvals === "off"
      ? []
      : (
          await tx
            .select({ userId: access.userId })
            .from(access)
            .where(
              and(eq(access.workspaceId, ws), eq(access.approver, true), inArray(access.role, ["owner", "marketer"])),
            )
        ).map((m) => m.userId);
  const who = await emails(tx, [...new Set([...changes.flatMap((c) => [...c.editors, ...c.approvedBy]), ...may])]);
  return {
    approvers: may.map((a) => who.get(a) ?? a),
    revision: w!.draftRevision,
    baseVersion: d.baseVersion,
    published: pub.version,
    rebaseNeeded: d.baseVersion !== pub.version,
    approvals: w!.approvals,
    config,
    changes: changes.map(({ editors, ...c }) => ({
      ...c,
      editedBy: editors.map((e) => who.get(e) ?? e),
      approvedBy: c.approvedBy.map((a) => who.get(a) ?? a),
    })),
    unfinished: unfinishedIn(deps, base, config),
    warnings: warnings(deps, config),
  };
}

// B293: changes that can't go live yet, each with what it waits for.
function unfinishedIn(deps: ApiDeps, base: Config, config: Config): Record<string, { needs: string[] }> {
  const out: Record<string, { needs: string[] }> = {};
  for (const [name, d] of Object.entries(config.destinations)) {
    const needs = unfinished(d, deps.catalogue[d.module]);
    if (needs.length) out[`destinations.${name}`] = { needs };
  }
  // An audience can't name a tool that isn't live.
  for (const [name, a] of Object.entries(config.audiences)) {
    const waits = a.destinations.filter((x) => out[`destinations.${x}`] && !base.destinations[x]);
    if (waits.length)
      out[`audiences.${name}`] = {
        needs: waits.map((x) => deps.catalogue[config.destinations[x]!.module]?.title ?? x),
      };
  }
  return out;
}

// B166: a codeless rule whose event an ad platform takes as a purchase reports revenue the browser saw.
function warnings(deps: ApiDeps, config: Config): { item: string; message: string }[] {
  return Object.entries(config.rules).flatMap(([id, r]) => {
    const to = purchasesFor(config, deps.catalogue, r.event);
    if (!r.enabled || to.length === 0) return [];
    const names = to.map((n) => deps.catalogue[config.destinations[n]!.module]?.title ?? n);
    return [
      {
        item: `rules.${id}`,
        message: `${names.join(" and ")} ${to.length > 1 ? "take" : "takes"} ${r.event} as a purchase. Revenue seen in the browser can be wrong. Ad blockers drop it, a reloaded thank-you page counts it twice, and the page can show a different total from the order. Send ${r.event} from your server instead.`,
      },
    ];
  });
}

export async function putDraft(deps: ApiDeps, tx: Tx, ws: string, actor: Actor, body: unknown, revision: number) {
  const parsed = configSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(422, "the draft does not match the config schema", issues(parsed.error));
  const next = parsed.data;
  const leaked = credentialIssues(next, deps.catalogue);
  if (leaked.length) throw new ApiError(422, "a credential belongs in a connection", leaked);
  const now = deps.now();
  const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, ws)).for("update");
  // A save from a stale copy would undo someone else's change.
  if (w!.draftRevision !== revision)
    throw new ApiError(409, "someone changed the draft since you loaded it. Reload it and make your change again");
  const pub = await published(tx, ws);
  const [d] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws));
  const prev = d ? configSchema.parse(d.body) : pub.config;
  const base = d ? ((await versionConfig(tx, ws, d.baseVersion)) ?? pub.config) : pub.config;
  const edited = diff(prev, next).map((c) => c.item);
  const pending = new Set(diff(base, next).map((c) => c.item));
  const authors: Record<string, string[]> = {};
  for (const i of pending) {
    const had = d?.authors[i] ?? [];
    authors[i] = edited.includes(i) && !had.includes(actor.userId) ? [...had, actor.userId] : had;
  }
  if (edited.length) await bump(tx, ws);
  if (pending.size === 0) {
    await tx.delete(drafts).where(eq(drafts.workspaceId, ws));
  } else if (d) {
    await tx
      .update(drafts)
      .set({ body: next, authors, updatedBy: actor.userId, updatedAt: now })
      .where(eq(drafts.workspaceId, ws));
  } else {
    await tx.insert(drafts).values({
      workspaceId: ws,
      baseVersion: pub.version,
      body: next,
      authors,
      updatedBy: actor.userId,
      updatedAt: now,
    });
  }
  if (edited.length) await audit(tx, ws, actor, now, "draft.edit", null, { items: edited });
  return draftView(deps, tx, ws);
}

// B223: chosen changes, or all of them, go back to how the draft's base had them.
export async function discard(
  deps: ApiDeps,
  tx: Tx,
  ws: string,
  actor: Actor,
  req: { items?: string[] | undefined; revision: number },
) {
  const [d] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws));
  if (!d) return draftView(deps, tx, ws);
  const draft = configSchema.parse(d.body);
  const base = (await versionConfig(tx, ws, d.baseVersion)) ?? (await published(tx, ws)).config;
  const drop = req.items && new Set(req.items);
  const keep = drop
    ? diff(base, draft)
        .map((c) => c.item)
        .filter((i) => !drop.has(i))
    : [];
  return putDraft(deps, tx, ws, actor, applyItems(base, draft, keep), req.revision);
}

// D23: an approval records the hashes of the items it covers.
export async function approve(deps: ApiDeps, tx: Tx, ws: string, actor: Actor, seen: Record<string, string>) {
  const view = await draftView(deps, tx, ws);
  const byItem = new Map(view.changes.map((c) => [c.item, c]));
  const [d] = await tx.select({ authors: drafts.authors }).from(drafts).where(eq(drafts.workspaceId, ws));
  for (const [item, hash] of Object.entries(seen)) {
    const c = byItem.get(item);
    if (!c || c.hash !== hash) throw new ApiError(409, `${item} changed since you looked at it. Review it again`);
    if (d?.authors[item]?.includes(actor.userId))
      throw new ApiError(403, `you changed ${item}, so someone else must approve it`);
  }
  if (Object.keys(seen).length === 0) throw new ApiError(400, "name the items you approve");
  const now = deps.now();
  await tx.insert(approvals).values({ workspaceId: ws, approver: actor.userId, items: seen, at: now });
  await audit(tx, ws, actor, now, "approve", null, { items: Object.keys(seen) });
  return draftView(deps, tx, ws);
}

export async function publish(
  deps: ApiDeps,
  tx: Tx,
  ws: string,
  actor: Actor,
  req: { items?: string[] | undefined; note?: string | undefined },
) {
  const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, ws)).for("update");
  const [d] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws)).for("update");
  if (!d) throw new ApiError(409, "the draft has no changes to publish");
  const pub = await published(tx, ws);
  if (d.baseVersion !== pub.version) {
    throw new ApiError(
      409,
      `the draft is based on version ${d.baseVersion} but version ${pub.version} is published. Rebase the draft first`,
    );
  }
  const draft = configSchema.parse(d.body);
  const changed = diff(pub.config, draft).map((c) => c.item);
  const chosen = req.items ?? changed;
  for (const i of chosen) if (!changed.includes(i)) throw new ApiError(400, `${i} has no change to publish`);
  if (chosen.length === 0) throw new ApiError(400, "choose at least one item");
  const next = applyItems(pub.config, draft, chosen);

  // B242: a destination this publish leaves alone may have a stopped plugin.
  const problems = (await check(deps, tx, ws, next)).filter(
    (p) => !(p.path.endsWith(".module") && !chosen.includes(p.path.slice(0, -".module".length))),
  );
  if (problems.length) throw new ApiError(422, "the config has problems, so nothing was published", problems);

  // B312: only what this publish changes, so a tool from before the rule doesn't stop the rest.
  const rules = (await rulesFor(tx, ws)).get(ws)!;
  const eager = rules.consent ? asks(unasked(deps, next, (i) => chosen.includes(i))) : [];
  if (eager.length) throw new ApiError(422, "the config has problems, so nothing was published", eager);

  // B150, B154
  const level = stricter(w!.approvals, rules.approvals);
  const need = chosen.filter(
    (i) => level === "all" || (level === "protected" && isProtected(i, [pub.config, draft], deps.catalogue)),
  );
  if (need.length) {
    const di = items(draft);
    const rows = await tx.select().from(approvals).where(eq(approvals.workspaceId, ws));
    const missing = need.filter((i) => {
      const hash = itemHash(i, di.get(i));
      return !rows.some((a) => a.items[i] === hash && !(d.authors[i] ?? []).includes(a.approver));
    });
    if (missing.length)
      throw new ApiError(
        403,
        `waiting for approval of ${missing.join(", ")}`,
        missing.map((path) => ({ path, message: "needs approval" })),
      );
  }

  const now = deps.now();
  const version = pub.version + 1;
  const changes = diff(pub.config, next);
  await tx.insert(configVersions).values({
    workspaceId: ws,
    version,
    body: next,
    kind: "publish",
    author: actor.email,
    publishedAt: now,
    changes,
    note: req.note ?? null,
  });
  // What was not chosen stays in the draft, now based on the new version.
  const rest = diff(next, draft).map((c) => c.item);
  if (rest.length === 0) await tx.delete(drafts).where(eq(drafts.workspaceId, ws));
  else
    await tx
      .update(drafts)
      .set({
        baseVersion: version,
        authors: Object.fromEntries(Object.entries(d.authors).filter(([i]) => rest.includes(i))),
      })
      .where(eq(drafts.workspaceId, ws));
  await spendApprovals(tx, ws, chosen);
  await bump(tx, ws);
  await audit(tx, ws, actor, now, "publish", `version ${version}`, { items: chosen, note: req.note });
  return { version, changes };
}

// A published item's approvals are used up.
async function spendApprovals(tx: Tx, ws: string, published: string[]) {
  for (const a of await tx.select().from(approvals).where(eq(approvals.workspaceId, ws))) {
    const left = Object.fromEntries(Object.entries(a.items).filter(([i]) => !published.includes(i)));
    if (Object.keys(left).length === 0) await tx.delete(approvals).where(eq(approvals.id, a.id));
    else if (Object.keys(left).length !== Object.keys(a.items).length)
      await tx.update(approvals).set({ items: left }).where(eq(approvals.id, a.id));
  }
}

// B38: the schema, module settings, names, and the connections each destination needs.
async function check(deps: ApiDeps, tx: Tx, ws: string, config: Config): Promise<ConfigIssue[]> {
  const names = (
    await tx
      .select({ name: sources.name })
      .from(sources)
      .where(and(eq(sources.workspaceId, ws), isNull(sources.removedAt)))
  ).map((s) => s.name);
  const res = validateConfig(config, {
    catalogue: deps.catalogue,
    sourceNames: names,
    rollupDays: deps.rollupDays ?? 90,
  });
  const out = res.ok ? [] : [...res.issues];
  const kept = await keptFrom(tx, ws);
  for (const [key, d] of Object.entries(config.destinations))
    if (kept.has(d.module)) out.push({ path: `destinations.${key}.module`, message: notHere(kept.get(d.module)!) });
  const wanted = Object.values(config.destinations)
    .map((d) => d.connection)
    .filter((x): x is string => !!x);
  const conns = wanted.length
    ? await tx
        .select()
        .from(connections)
        .where(and(eq(connections.workspaceId, ws), inArray(connections.name, wanted), isNull(connections.deletedAt)))
    : [];
  for (const [key, d] of Object.entries(config.destinations)) {
    const module = deps.catalogue[d.module];
    if (!module) continue;
    const required = module.secrets.filter(
      (s) => module.settings instanceof z.ZodObject && !module.settings.shape[s].safeParse(undefined).success,
    );
    if (!d.connection) {
      if (required.length)
        out.push({
          path: `destinations.${key}.connection`,
          message: `${module.title} needs a connection with ${required.join(", ")}`,
        });
      continue;
    }
    const conn = conns.find((c) => c.name === d.connection);
    if (!conn) out.push({ path: `destinations.${key}.connection`, message: `no connection named ${d.connection}` });
    else if (conn.module !== d.module)
      out.push({ path: `destinations.${key}.connection`, message: `${d.connection} is a ${conn.module} connection` });
    else
      for (const s of required)
        if (!(s in (conn.hints as Record<string, string>)))
          out.push({ path: `destinations.${key}.connection`, message: `${d.connection} has no ${s}` });
  }
  return out;
}

// B153: no approval, recorded with its reason.
export async function rollback(
  deps: ApiDeps,
  tx: Tx,
  ws: string,
  actor: Actor,
  req: { version: number; reason: string },
) {
  await tx.select().from(workspaces).where(eq(workspaces.id, ws)).for("update");
  const pub = await published(tx, ws);
  const target = req.version >= 1 && req.version < pub.version ? await versionConfig(tx, ws, req.version) : undefined;
  if (!target) throw new ApiError(400, `version ${req.version} is not an earlier published version`);
  // Its connections must still exist (D32), and so must a tool this brings back (B241, B245).
  const back = (i: ConfigIssue) =>
    i.path.endsWith(".module") && !pub.config.destinations[i.path.slice("destinations.".length, -".module".length)];
  const missing = (await check(deps, tx, ws, target)).filter((i) => i.path.endsWith(".connection") || back(i));
  const turned = new Set(diff(pub.config, target).map((c) => c.item));
  if ((await rulesFor(tx, ws)).get(ws)!.consent) missing.push(...asks(unasked(deps, target, (i) => turned.has(i))));
  if (missing.length)
    throw new ApiError(
      409,
      `version ${req.version} cannot come back: ${missing.map((i) => i.message).join(", ")}`,
      missing,
    );
  const now = deps.now();
  const version = pub.version + 1;
  const changes = diff(pub.config, target);
  await tx.insert(configVersions).values({
    workspaceId: ws,
    version,
    body: target,
    kind: "rollback",
    author: actor.email,
    publishedAt: now,
    changes,
    note: req.reason,
  });
  await audit(tx, ws, actor, now, "rollback", `version ${version}`, { to: req.version, reason: req.reason });
  // A client holding the config from before would otherwise save over the rollback.
  await bump(tx, ws);
  return { version, changes };
}

// Reapplies the draft's changes on the published version. Items also changed there are named.
export async function rebase(deps: ApiDeps, tx: Tx, ws: string, actor: Actor) {
  await tx.select().from(workspaces).where(eq(workspaces.id, ws)).for("update");
  const [d] = await tx.select().from(drafts).where(eq(drafts.workspaceId, ws)).for("update");
  const pub = await published(tx, ws);
  if (!d || d.baseVersion === pub.version) return { conflicts: [], draft: await draftView(deps, tx, ws) };
  const base = (await versionConfig(tx, ws, d.baseVersion)) ?? EMPTY_CONFIG;
  const draft = configSchema.parse(d.body);
  const mine = diff(base, draft).map((c) => c.item);
  const theirs = new Set(diff(base, pub.config).map((c) => c.item));
  const next = applyItems(pub.config, draft, mine);
  const pending = diff(pub.config, next).map((c) => c.item);
  if (pending.length === 0) await tx.delete(drafts).where(eq(drafts.workspaceId, ws));
  else
    await tx
      .update(drafts)
      .set({
        baseVersion: pub.version,
        body: next,
        authors: Object.fromEntries(Object.entries(d.authors).filter(([i]) => pending.includes(i))),
        updatedBy: actor.userId,
        updatedAt: deps.now(),
      })
      .where(eq(drafts.workspaceId, ws));
  await bump(tx, ws);
  return { conflicts: mine.filter((i) => theirs.has(i)), draft: await draftView(deps, tx, ws) };
}

function issues(e: z.ZodError): ConfigIssue[] {
  return e.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
}

async function bump(tx: Tx, ws: string) {
  await tx
    .update(workspaces)
    .set({ draftRevision: sql`${workspaces.draftRevision} + 1` })
    .where(eq(workspaces.id, ws));
}
