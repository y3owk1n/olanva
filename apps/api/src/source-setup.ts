// Adding, changing, pausing and removing what events come from.
import type { Removal, RemovedSource, Source } from "@olanva/api-types";
import { connectors } from "@olanva/catalogue";
import { decryptSecrets } from "@olanva/config";
import { isRange } from "@olanva/cookies";
import {
  adCosts,
  adSplits,
  alertRules,
  asSystem,
  connections,
  hashSecret,
  newSecret,
  newWriteKey,
  sourceRejections,
  sources,
} from "@olanva/db";
import { snippet } from "@olanva/recipes";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "./audit.js";
import { needTool } from "./availability.js";
import { body } from "./body.js";
import { answer, type ApiDeps, ApiError, type Env, need } from "./context.js";
import { draftView, published } from "./drafts.js";
import { CURRENCY, chargesIn } from "./money.js";
import { canReturn, connectionFor, forget, parseSettings, removal, waitsFor } from "./sources.js";

const COUNTRY = z
  .string()
  .regex(/^[A-Za-z]{2}$/, "a two letter country code, such as US or GB")
  .transform((c) => c.toUpperCase());

// B229: a subdomain directly under one of the site's own addresses, as collect.shop.com for
// shop.com or www.shop.com. Anything else would set cookies the site never gets.
function collectHost(input: string, origins: string[]): string {
  const host = input.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const sites = origins.map((o) => new URL(o).hostname.replace(/^www\./, ""));
  const base = sites[0] ?? "your-site.com";
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host))
    throw new ApiError(400, `${host || "That"} is not a web address. Use a subdomain such as collect.${base}`);
  if (!sites.includes(host.split(".").slice(1).join(".")))
    throw new ApiError(400, `${host} is not under your site's address. Use a subdomain of it, such as collect.${base}`);
  return host;
}

// Whether a source is the site's consent banner (D71).
const asksConsent = (module: string | null) => {
  const m = connectors[module ?? ""];
  return m?.kind === "page" && !!m.asksConsent;
};

export function sourceSetupRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  w.get("/sources", async (c) => {
    const rows = await c.get("ws")((tx) =>
      tx
        .select({
          id: sources.id,
          name: sources.name,
          type: sources.type,
          writeKey: sources.writeKey,
          origins: sources.origins,
          auth: sources.auth,
          country: sources.country,
          currency: sources.currency,
          collectHost: sources.collectHost,
          ignore: sources.ignore,
          module: sources.module,
          connection: sources.connection,
          settings: sources.settings,
          apart: sources.apart,
          pausedAt: sources.pausedAt,
        })
        .from(sources)
        .where(and(eq(sources.workspaceId, c.get("member").workspaceId), isNull(sources.removedAt)))
        .orderBy(asc(sources.name)),
    );
    // B224: when each last sent something, and how much in the last day. Bounded to a week so it reads the time index.
    const now = deps.now();
    const seen = await c.get("ws")((tx) =>
      tx.execute<{ source_id: string; at: string; day: number }>(
        sql`select source_id, max(received_at) as at, (count(*) filter (where received_at > ${new Date(now.getTime() - 86_400_000).toISOString()}))::int as day
            from events where workspace_id = ${c.get("member").workspaceId} and received_at > ${new Date(now.getTime() - 7 * 86_400_000).toISOString()} group by source_id`,
      ),
    );
    const by = new Map(seen.rows.map((r) => [r.source_id, r]));
    // Whether a source quiet this week has ever sent, read from the (workspace, source, event) index.
    const ever = await c.get("ws")((tx) =>
      tx.execute<{ id: string; sent: boolean }>(
        sql`select s.id, exists (select 1 from events e where e.workspace_id = s.workspace_id and e.source_id = s.id) as sent from sources s where s.workspace_id = ${c.get("member").workspaceId}`,
      ),
    );
    const sent = new Set(ever.rows.filter((r) => r.sent).map((r) => r.id));
    // An ad account sends no events. It shows what it cost, and how the last read went (B257).
    const costs = new Map(
      (
        await c.get("ws")((tx) =>
          tx.execute<{
            id: string;
            spend: number | null;
            currency: string | null;
            at: string | null;
            error: string | null;
          }>(sql`
            select s.id, st.last_ok_at as at, st.last_error as error, a.spend, a.currency from sources s left join source_state st on st.source_id = s.id
            left join lateral (select currency, sum(spend)::float8 as spend from ad_costs a where a.source_id = s.id and a.day > ${new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10)}::date group by currency order by 2 desc limit 1) a on true
            where s.workspace_id = ${c.get("member").workspaceId}`),
        )
      ).rows.map((r) => [r.id, r]),
    );
    // What a page source tracked is the website's, so it is counted apart (B340).
    const heard = new Map(
      (
        await c.get("ws")((tx) =>
          tx.execute<{ id: string; at: string | null; n: number }>(sql`
            select s.id, st.last_ok_at as at, coalesce((select sum(d.received) from source_days d where d.source_id = s.id and d.day > ${new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10)}::date), 0)::int as n
            from sources s left join source_state st on st.source_id = s.id where s.workspace_id = ${c.get("member").workspaceId} and s.type = 'connector'`),
        )
      ).rows.map((r) => [r.id, r]),
    );
    // A website's collector address is what its collect host's DNS points at (B229).
    const collector = deps.collectorUrl ? new URL(deps.collectorUrl).hostname : null;
    const removed = await c.get("ws")((tx) =>
      tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, c.get("member").workspaceId), isNotNull(sources.removedAt)))
        .orderBy(desc(sources.removedAt)),
    );
    return c.json(
      answer<{ sources: Source[]; removed: RemovedSource[] }>({
        removed: removed.map((s) => ({
          id: s.id,
          name: s.name,
          type: s.type,
          module: s.module,
          removedAt: s.removedAt!,
          canReturn: canReturn(s),
        })),
        sources: rows.map((s) => ({
          ...s,
          lastEventAt: by.has(s.id) ? new Date(by.get(s.id)!.at).toISOString() : null,
          lastDay: by.get(s.id)?.day ?? 0,
          everSent: sent.has(s.id),
          tag:
            s.type === "browser" ? snippet(s.writeKey, s.collectHost ? `https://${s.collectHost}` : undefined) : null,
          ...(s.type === "browser" && { collector }),
          ...(asksConsent(s.module) && { asks: true }),
          ...(connectors[s.module ?? ""]?.kind === "page" && {
            page: {
              month: heard.get(s.id)?.n ?? 0,
              at: heard.get(s.id)?.at ? new Date(heard.get(s.id)!.at!).toISOString() : null,
            },
          }),
          ...((connectors[s.module ?? ""]?.kind === "costs" || costs.get(s.id)?.spend) && {
            cost: {
              spend: costs.get(s.id)?.spend ?? null,
              currency: costs.get(s.id)?.currency ?? null,
              readAt: costs.get(s.id)?.at ? new Date(costs.get(s.id)!.at!).toISOString() : null,
              error: costs.get(s.id)?.error ?? null,
            },
          }),
        })),
      }),
    );
  });

  w.post("/sources", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z.object({
        name: z.string().trim().min(1).max(100),
        type: z.enum(["browser", "server", "connector"]),
        origins: z.array(z.url()).default([]),
        auth: z.enum(["secret", "writeKey"]).default("secret"),
        country: COUNTRY.optional(),
        currency: CURRENCY.optional(),
        // A connector (D27): its module, the connection with its secrets, and its settings.
        module: z.string().optional(),
        connection: z.string().optional(),
        settings: z.record(z.string(), z.unknown()).default({}),
      }),
    );
    if (b.type === "browser" && b.origins.length === 0)
      throw new ApiError(400, "a browser source needs the origins of its sites");
    const connector = b.type === "connector" ? connectors[b.module ?? ""] : undefined;
    if (b.type === "connector" && !connector) throw new ApiError(400, `${b.module} is not a source here. See Tools`);
    const settings = connector ? parseSettings(connector, b.settings) : {};
    const writeKey = newWriteKey();
    const secret = b.type === "server" && b.auth === "secret" ? newSecret() : undefined;
    const [s] = await c.get("ws")(async (tx) => {
      if (connector) await needTool(tx, m.workspaceId, connector.name);
      // Rules and alerts name a source, so a name is one source's.
      const [taken] = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, b.name), isNull(sources.removedAt)));
      if (taken) throw new ApiError(409, `there is already a source called ${b.name}. Pick another name`);
      // B344: beside one that is still connected it is another account. After one was removed it is the
      // same one connected again, so it goes on with the same ids. The name is one source's, so apart is too.
      const [other] = connector?.ownIds?.length
        ? await tx
            .select({ id: sources.id })
            .from(sources)
            .where(
              and(
                eq(sources.workspaceId, m.workspaceId),
                eq(sources.module, connector.name),
                isNull(sources.removedAt),
              ),
            )
            .limit(1)
        : [];
      const apart = other ? b.name : null;
      const r = await tx
        .insert(sources)
        .values({
          workspaceId: m.workspaceId,
          name: b.name,
          type: b.type,
          writeKey,
          origins: b.origins.map((o) => new URL(o).origin),
          auth: b.auth,
          country: b.country ?? null,
          currency: b.currency ?? null,
          secretHash: secret ? hashSecret(secret) : null,
          apart,
          ...(connector && {
            module: connector.name,
            connection: await connectionFor(tx, m.workspaceId, connector, b.connection),
            settings,
          }),
        })
        .returning({ id: sources.id });
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.create", b.name, { type: b.type });
      // The vendor is told the address here. If it won't have it, the source isn't made, and what it said is shown.
      if (connector?.kind === "webhook" && connector.subscribe) {
        if (!deps.collectorUrl)
          throw new ApiError(
            400,
            `${connector.title} has to be told this Olanva's address, and it doesn't know its own. Ask whoever runs it to set OLANVA_COLLECTOR_URL`,
          );
        const [conn] = await tx
          .select()
          .from(connections)
          .where(
            and(
              eq(connections.workspaceId, m.workspaceId),
              eq(connections.name, b.connection ?? ""),
              isNull(connections.deletedAt),
            ),
          );
        try {
          await connector.subscribe({
            url: `${deps.collectorUrl.replace(/\/$/, "")}/v1/hooks/${r[0]!.id}`,
            settings: settings as never,
            secrets: conn ? decryptSecrets(deps.secretKey, conn.secrets) : {},
            fetch: deps.fetch ?? fetch,
          });
        } catch (err) {
          throw new ApiError(400, err instanceof Error ? err.message : String(err));
        }
      }
      return r;
    });
    return c.json({ source: { id: s!.id, name: b.name, type: b.type, writeKey, ...(secret ? { secret } : {}) } }, 201);
  });

  // B45: the country phone numbers from this source are read in when an event names none. A
  // connector's connection and settings change here too, at once (B123).
  w.patch("/sources/:id", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const b = await body(
      c.req.raw,
      z.object({
        origins: z
          .array(z.url({ protocol: /^https?$/ }))
          .min(1, "a website needs at least one address")
          .max(50)
          .optional(),
        country: COUNTRY.nullable().optional(),
        currency: CURRENCY.nullable().optional(),
        collectHost: z.string().trim().toLowerCase().max(253).nullable().optional(),
        ignore: z
          .array(z.string().trim().refine(isRange, "an address such as 203.0.113.7, or a range such as 203.0.113.0/24"))
          .max(100)
          .optional(),
        connection: z.string().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        paused: z.boolean().optional(),
      }),
    );
    if (!z.uuid().safeParse(c.req.param("id")).success) throw new ApiError(404, "no such source");
    const [s] = await c.get("ws")(async (tx) => {
      const [cur] = await tx
        .select()
        .from(sources)
        .where(
          and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, c.req.param("id")), isNull(sources.removedAt)),
        );
      if (!cur) return [];
      const connector = connectors[cur.module ?? ""];
      if (!connector && (b.connection !== undefined || b.settings !== undefined))
        throw new ApiError(400, "only a connector source has a connection or settings");
      if (b.origins && cur.type !== "browser") throw new ApiError(400, "only a website source has addresses");
      const origins = b.origins && [...new Set(b.origins.map((o) => new URL(o).origin))];
      if (b.paused && cur.module === "csv")
        throw new ApiError(400, "nothing is connected here, so there is nothing to pause");
      if (b.ignore && cur.type !== "browser") throw new ApiError(400, "only a website source leaves out addresses");
      if (b.collectHost && cur.type !== "browser") throw new ApiError(400, "only a website source has a collect host");
      const set = {
        ...(origins && { origins }),
        ...(b.country !== undefined && { country: b.country }),
        ...(b.currency !== undefined && { currency: b.currency }),
        ...(b.ignore && { ignore: [...new Set(b.ignore)] }),
        ...(b.paused !== undefined &&
          b.paused !== (cur.pausedAt !== null) &&
          (b.paused ? { pausedAt: deps.now() } : { pausedAt: null, resumedAt: deps.now() })),
        ...(b.collectHost !== undefined && {
          collectHost: b.collectHost && collectHost(b.collectHost, origins ?? cur.origins),
        }),
        ...(connector &&
          b.connection !== undefined && {
            connection: await connectionFor(tx, m.workspaceId, connector, b.connection),
          }),
        ...(connector && b.settings !== undefined && { settings: parseSettings(connector, b.settings) }),
      };
      if (Object.keys(set).length === 0) return [cur];
      if (b.currency && !cur.currency) await chargesIn(tx, m.workspaceId, cur.id, b.currency);
      // Across workspaces, which this one's rows can't see.
      const taken = set.collectHost
        ? await asSystem(deps.db, (sys) =>
            sys.execute(sql`select 1 from sources where collect_host = ${set.collectHost} and id <> ${cur.id}`),
          )
        : { rows: [] };
      if (taken.rows.length) throw new ApiError(409, `another source already collects on ${set.collectHost}`);
      const r = await tx.update(sources).set(set).where(eq(sources.id, cur.id)).returning();
      // On the list now, so it is no longer turned away (B276).
      for (const o of origins ?? [])
        await tx
          .delete(sourceRejections)
          .where(and(eq(sourceRejections.sourceId, cur.id), eq(sourceRejections.reason, `site ${o}`)));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.update", cur.name, b);
      return r;
    });
    if (!s) throw new ApiError(404, "no such source");
    return c.json({
      origins: s.origins,
      country: s.country,
      currency: s.currency,
      collectHost: s.collectHost,
      ignore: s.ignore,
      connection: s.connection,
      settings: s.settings,
    });
  });

  // B342: what would change, said before it does.
  w.get("/sources/:id/removal", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    return c.json(
      answer<Removal>(
        await c.get("ws")(async (tx) => {
          const [cur] = await tx
            .select()
            .from(sources)
            .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id), isNull(sources.removedAt)));
          if (!cur) throw new ApiError(404, "no such source");
          return removal(deps, tx, cur);
        }),
      ),
    );
  });

  // B342: nothing comes in from it any more. What it brought stays, as reports are made of it.
  w.delete("/sources/:id", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    const { costs } = z.object({ costs: z.enum(["keep", "remove"]).catch("keep") }).parse(c.req.query());
    await c.get("ws")(async (tx) => {
      const [cur] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id), isNull(sources.removedAt)))
        .for("update");
      if (!cur) throw new ApiError(404, "no such source");
      if (cur.module === "csv")
        throw new ApiError(400, "nothing is connected here, as this is what a file or a person brought in");
      // An event told to wait for this source's copy would wait for nothing.
      const { config } = await published(tx, m.workspaceId);
      const draft = await draftView(deps, tx, m.workspaceId);
      const waits = waitsFor(cur.name, [config, draft.config]);
      if (waits)
        throw new ApiError(
          409,
          `${waits} is taken from ${cur.name}. Pick another source for it under Tracking and publish, then remove this one`,
        );
      await tx
        .update(sources)
        .set({ removedAt: deps.now(), connection: null, collectHost: null })
        .where(eq(sources.id, id));
      if (cur.connection) await forget(deps, tx, m.workspaceId, cur.connection, [config, draft.config]);
      await tx
        .delete(alertRules)
        .where(
          and(
            eq(alertRules.workspaceId, m.workspaceId),
            eq(alertRules.kind, "silence"),
            eq(alertRules.source, cur.name),
          ),
        );
      if (costs === "remove")
        for (const t of [adCosts, adSplits])
          await tx.delete(t).where(and(eq(t.workspaceId, m.workspaceId), eq(t.sourceId, id)));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.remove", cur.name, { costs });
    });
    return c.body(null, 204);
  });

  // B342: put back as it was. One that needed a key is connected anew, as its key is gone.
  w.post("/sources/:id/back", async (c) => {
    const m = c.get("member");
    need(m, "manage");
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw new ApiError(404, "no such source");
    await c.get("ws")(async (tx) => {
      const [cur] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, id), isNotNull(sources.removedAt)))
        .for("update");
      if (!cur) throw new ApiError(404, "no such removed source");
      if (!canReturn(cur))
        throw new ApiError(409, `the key ${cur.name} used was deleted with it. Connect it again as a new source`);
      const [taken] = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.name, cur.name), isNull(sources.removedAt)));
      if (taken) throw new ApiError(409, `another source is called ${cur.name} now`);
      await tx
        .update(sources)
        .set({ removedAt: null, pausedAt: null, resumedAt: deps.now() })
        .where(eq(sources.id, id));
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "source.back", cur.name);
    });
    return c.body(null, 204);
  });
  return w;
}
