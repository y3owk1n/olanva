import type { AdCosts, CostPreview } from "@olanva/api-types";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { adCosts, newWriteKey, sources, type Tx } from "@olanva/db";
import { fromFile, reportingCurrency } from "@olanva/insights";
import { amountOf, channelOfAds, costSpec, PLATFORMS, readCosts, spread, type CostRow } from "@olanva/files";
import { connectors } from "@olanva/catalogue";
import { audit } from "./audit.js";
import { body } from "./body.js";
import { answer, ApiError, need, type ApiDeps, type Env } from "./context.js";

const DAY = 86_400_000;
const iso = (at: number) => new Date(at).toISOString().slice(0, 10);
const request = z.object({ csv: z.string().max(20_000_000), file: z.string().max(200).optional(), spec: costSpec });

// Sum of each day in what the workspace reports in, at that day's own rate (D39).
async function worth(tx: Tx, ws: string, rows: CostRow[], currency: string | null) {
  const sums = new Map<string, { day: string; currency: string; amount: number }>();
  for (const r of rows) {
    const k = `${r.day} ${r.currency}`;
    (sums.get(k) ?? sums.set(k, { day: r.day, currency: r.currency, amount: 0 }).get(k)!).amount += r.spend;
  }
  return (
    await tx.execute<{ day: string; currency: string; amount: number; value: number | null }>(
      sql`select x.day::text as day, x.currency, x.amount::float8 as amount, ol_convert(${ws}, x.amount, x.currency, ${currency}::text, x.day)::float8 as value from jsonb_to_recordset(${JSON.stringify([...sums.values()])}::jsonb) as x(day date, currency text, amount numeric) order by x.day`,
    )
  ).rows;
}

// Days a connected account already has costs for. Its own numbers count there, not a file's.
async function covered(tx: Tx, ws: string, platform: string, days: string[]) {
  if (!days.length) return [];
  const { rows } = await tx.execute<{ day: string }>(
    sql`select distinct a.day::text as day from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and a.platform = ${platform} and not ${fromFile} and a.day between ${days[0]!}::date and ${days.at(-1)!}::date order by 1`,
  );
  const set = new Set(days);
  return rows.map((r) => r.day).filter((d) => set.has(d));
}

// B272: what ads cost, by platform, however it comes in.
export function adCostRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  // Each platform's costs added by hand or by file are a source of their own. What a campaign had
  // on these days is replaced, so the same file twice counts once.
  async function save(tx: Tx, ws: string, actor: Env["Variables"]["actor"], platform: string, rows: CostRow[]) {
    const name = `ad-costs-${platform}`;
    let [s] = await tx
      .select()
      .from(sources)
      .where(and(eq(sources.workspaceId, ws), eq(sources.name, name)));
    if (s && s.module !== "csv") throw new ApiError(400, `the source ${name} is not a file import. Rename it first`);
    s ??= (
      await tx
        .insert(sources)
        .values({ workspaceId: ws, name, type: "connector", module: "csv", writeKey: newWriteKey(), origins: [] })
        .returning()
    )[0]!;
    const days = [...new Set(rows.map((r) => r.day))];
    const [ids, names] = [new Set(rows.map((r) => r.campaignId)), new Set(rows.map((r) => r.campaign))].map((x) => [
      ...x,
    ]) as [string[], string[]];
    const text = (xs: string[]) => sql`(select jsonb_array_elements_text(${JSON.stringify(xs)}::jsonb))`;
    await tx
      .delete(adCosts)
      .where(
        and(
          eq(adCosts.workspaceId, ws),
          eq(adCosts.sourceId, s.id),
          sql`${adCosts.day}::text in ${text(days)}`,
          sql`(${adCosts.campaignId} in ${text(ids)} or ${adCosts.campaign} in ${text(names)})`,
        ),
      );
    for (let i = 0; i < rows.length; i += 1000)
      await tx.insert(adCosts).values(
        rows.slice(i, i + 1000).map((r) => ({
          workspaceId: ws,
          sourceId: s!.id,
          platform,
          channel: channelOfAds(platform),
          ...r,
          clicks: Math.round(r.clicks),
          impressions: Math.round(r.impressions),
        })),
      );
    await audit(tx, ws, actor, deps.now(), "costs.add", name, {
      platform,
      campaigns: names.length,
      from: days.sort()[0],
      to: days.at(-1),
    });
  }

  w.get("/spend", async (c) => {
    const ws = c.get("member").workspaceId;
    const now = deps.now().getTime();
    const since = iso(now - 29 * DAY);
    const today = iso(now);
    const out = await c.get("ws")(async (tx) => {
      const { currency } = await reportingCurrency(tx, ws);
      const spent = (
        await tx.execute<{
          platform: string;
          source: string;
          file: boolean;
          currency: string;
          amount: number;
          value: number | null;
          to: string;
        }>(sql`
        select a.platform, a.source_id as source, ${fromFile} as file, a.currency, (sum(a.spend) filter (where a.day >= ${since}::date and a.day <= ${today}::date))::float8 as amount,
          (sum(ol_convert(${ws}, a.spend::numeric, a.currency, ${currency}, a.day)) filter (where a.day >= ${since}::date and a.day <= ${today}::date))::float8 as value, max(a.day)::text as to
        from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws}
          and not (${fromFile} and exists (select 1 from ad_costs b join sources t on t.id = b.source_id where b.workspace_id = a.workspace_id and b.platform = a.platform and b.day = a.day and t.module <> 'csv'))
        group by 1, 2, 3, 4`)
      ).rows;
      const connected = (
        await tx.execute<{ id: string; name: string; module: string; at: string | null; error: string | null }>(
          sql`select s.id, s.name, s.module, st.last_ok_at as at, st.last_error as error from sources s left join source_state st on st.source_id = s.id where s.workspace_id = ${ws} and s.removed_at is null and s.type = 'connector' and s.module <> 'csv'`,
        )
      ).rows;
      const added = (
        await tx.execute<{
          source: string;
          platform: string;
          id: string;
          campaign: string;
          currency: string;
          amount: number;
          from: string;
          to: string;
        }>(sql`
        select a.source_id as source, a.platform, a.campaign_id as id, (array_agg(a.campaign order by a.day desc))[1] as campaign, a.currency, sum(a.spend)::float8 as amount, min(a.day)::text as from, max(a.day)::text as to
        from ad_costs a join sources s on s.id = a.source_id where a.workspace_id = ${ws} and ${fromFile} group by 1, 2, 3, 5 order by max(a.day) desc, sum(a.spend) desc limit 100`)
      ).rows;
      return { currency, spent, connected, added };
    });
    return c.json(
      answer<AdCosts>({
        currency: out.currency,
        platforms: PLATFORMS.map((platform) => {
          const mine = out.spent.filter((r) => r.platform === platform);
          const module = Object.values(connectors).find((m) => m.kind === "costs" && m.platform === platform);
          const last = (rows: typeof mine) =>
            rows
              .map((r) => r.to)
              .sort()
              .at(-1) ?? null;
          return {
            platform,
            // The connector that reads it hourly, when there is one.
            module: module?.name ?? null,
            accounts: out.connected
              .filter((s) => s.module === module?.name)
              .map((s) => ({
                id: s.id,
                name: s.name,
                readAt: s.at ? new Date(s.at).toISOString() : null,
                error: s.error,
              })),
            spend: mine.reduce((n, r) => n + (r.value ?? 0), 0),
            unrated: mine
              .filter((r) => r.amount && r.value === null)
              .map((r) => ({ currency: r.currency, amount: r.amount })),
            // The last day a file or a person gave a cost for.
            added: last(mine.filter((r) => r.file)),
          };
        }),
        added: out.added,
      }),
    );
  });

  w.post("/spend/preview", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, request);
    return c.json(
      answer<CostPreview>(
        await c.get("ws")(async (tx) => {
          const { currency } = await reportingCurrency(tx, m.workspaceId);
          // A file that names no currency is likely in the workspace's own, and the page says so.
          const f = readCosts(b.csv, { ...b.spec, currency: b.spec.currency ?? currency ?? undefined });
          const ready = !f.needs.length;
          const rows = ready ? f.rows : [];
          const days = [...new Set(rows.map((r) => r.day))].sort();
          const sums = ready ? await worth(tx, m.workspaceId, rows, currency) : [];
          const by = new Map<string, { campaign: string; amounts: Record<string, number>; clicks: number }>();
          for (const r of f.rows) {
            const x =
              by.get(r.campaignId) ??
              by.set(r.campaignId, { campaign: r.campaign, amounts: {}, clicks: 0 }).get(r.campaignId)!;
            x.amounts[r.currency] = (x.amounts[r.currency] ?? 0) + r.spend;
            x.clicks += r.clicks;
          }
          const total: Record<string, number> = {};
          for (const r of f.rows) total[r.currency] = (total[r.currency] ?? 0) + r.spend;
          const most = (x: { amounts: Record<string, number> }) => Math.max(...Object.values(x.amounts));
          return {
            header: f.header,
            columns: f.columns,
            needs: f.needs,
            ask: f.ask,
            currency: f.currency,
            said: f.said,
            total: Object.entries(total).map(([cur, amount]) => ({ currency: cur, amount })),
            campaigns: [...by.values()]
              .sort((a, z_) => most(z_) - most(a))
              .slice(0, 5)
              .map((x) => ({
                campaign: x.campaign,
                amount: most(x),
                clicks: Math.round(x.clicks),
                currency: Object.entries(x.amounts).sort((p, q) => q[1] - p[1])[0]![0],
              })),
            campaignCount: by.size,
            series: sums.map((s) => ({ day: s.day, amount: s.value ?? s.amount })),
            unrated: [...new Set(sums.filter((s) => s.value === null && s.amount).map((s) => s.currency))],
            skipped: f.skipped.slice(0, 20),
            skippedCount: f.skipped.length,
            covered: (await covered(tx, m.workspaceId, b.spec.platform, days)).length,
          };
        }),
      ),
    );
  });

  w.post("/spend", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, request);
    const f = readCosts(b.csv, b.spec);
    if (f.needs.length)
      throw new ApiError(
        400,
        `the file doesn't say ${f.needs.map((n) => ({ campaign: "which column is the campaign", cost: "which column is the cost", period: "which days it covers", currency: "its currency", dates: `which day ${f.ask} is` })[n]).join(", or ")}`,
      );
    if (!f.rows.length) throw new ApiError(400, "no row has a campaign and a cost");
    await c.get("ws")((tx) => save(tx, m.workspaceId, c.get("actor"), b.spec.platform, f.rows));
    return c.json({
      days: new Set(f.rows.map((r) => r.day)).size,
      campaigns: new Set(f.rows.map((r) => r.campaignId)).size,
      skipped: f.skipped.length,
    });
  });

  // One cost, such as what an influencer was paid, over the days it was for.
  w.post("/spend/one", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(
      c.req.raw,
      z.object({
        campaign: z.string().trim().min(1).max(200),
        amount: z.string().max(40),
        currency: z.string().regex(/^[A-Z]{3}$/),
        period: costSpec.shape.period.unwrap(),
        platform: z.enum(PLATFORMS),
      }),
    );
    const amount = amountOf(b.amount);
    if (amount === undefined || amount <= 0) throw new ApiError(400, "Write the cost as an amount, such as 120.00");
    const rows = spread(b.period.from, b.period.to, amount).map(([day, spend]) => ({
      day,
      campaignId: b.campaign,
      campaign: b.campaign,
      spend,
      currency: b.currency,
      clicks: 0,
      impressions: 0,
    }));
    await c.get("ws")((tx) => save(tx, m.workspaceId, c.get("actor"), b.platform, rows));
    return c.json({ days: rows.length }, 201);
  });

  w.post("/spend/remove", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ source: z.uuid(), campaign: z.string().min(1) }));
    await c.get("ws")(async (tx) => {
      const [s] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.workspaceId, m.workspaceId), eq(sources.id, b.source), inArray(sources.module, ["csv"])));
      if (!s) throw new ApiError(404, "no such cost");
      await tx
        .delete(adCosts)
        .where(
          and(eq(adCosts.workspaceId, m.workspaceId), eq(adCosts.sourceId, s.id), eq(adCosts.campaignId, b.campaign)),
        );
      await audit(tx, m.workspaceId, c.get("actor"), deps.now(), "costs.remove", s.name, { campaign: b.campaign });
    });
    return c.body(null, 204);
  });

  return w;
}
