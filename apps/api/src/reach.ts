import type { Reach } from "@olanva/api-types";
import { warehouseState } from "@olanva/db";
import { roomy } from "@olanva/insights";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { type ApiDeps, type Env, answer } from "./context.js";
import { SKIP_WORDS } from "./status-words.js";

export function reachRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  // B263: for each event that came in, how many reached each destination and what became of the
  // rest. An event counts once however many copies or paths it had, by the best that happened.
  w.get("/reach", async (c) => {
    const ws = c.get("member").workspaceId;
    const days = Number(z.enum(["1", "7", "30"]).catch("7").parse(c.req.query("days")));
    const since = new Date(deps.now().getTime() - days * 86_400_000).toISOString();
    // Not what Olanva made itself, such as an audience entry.
    const mine = sql`e.type in ('track', 'page') and e.body->'context'->'library'->>'name' is distinct from 'olanva'`;
    const [came, went, failed, batches] = await c.get("ws")(async (tx) => {
      await roomy(tx);
      // What came in, once and narrow, as the counts below each need it. An id is a number here, which
      // takes far less room to tell apart.
      await tx.execute(sql`create temp table ol_came on commit drop as
        select e.id as row, coalesce(e.name, e.type) as event, hashtextextended(e.event_id, 0) as id, e.received_at as at from events e where e.workspace_id = ${ws} and e.received_at >= ${since}::timestamptz and ${mine}`);
      await tx.execute(sql`analyze ol_came`);
      return [
        await tx.execute<{ event: string; n: number; at: string }>(
          sql`select event, count(*)::int as n, max(at) as at from (select event, id, max(at) as at from ol_came group by 1, 2) x group by 1 order by 2 desc limit 200`,
        ),
        await tx.execute<{
          event: string;
          destination: string;
          state: "sent" | "failed" | "waiting" | "unsure" | "held";
          why: string | null;
          n: number;
        }>(sql`
          -- The best that became of it, first by its number, and what held it when nothing did better. The
          -- number and the reason stay apart, as making them one text is slow over millions.
          select event, destination, (array['sent', 'failed', 'waiting', 'unsure', 'held', 'held'])[best] as state, case when best = 5 then why end as why, count(*)::int as n from (
            select e.event, d.destination,
              min(case when d.status in ('sent', 'fired') then 1 when d.status in ('dead', 'failed') then 2 when d.status in ('pending', 'retrying') then 3 when d.status = 'unconfirmed' then 4 when d.skip_reason <> 'duplicate' then 5 else 6 end) as best,
              min(d.skip_reason collate "C") filter (where d.status = 'skipped' and d.skip_reason <> 'duplicate') as why
            from ol_came e join deliveries d on d.event_row = e.row where d.workspace_id = ${ws} group by e.event, d.destination, e.id
          ) x group by 1, 2, 3, 4`),
        await tx.execute<{
          event: string;
          destination: string;
          id: string;
          error: { message?: string; fix?: string } | null;
          at: string;
        }>(sql`
          select distinct on (e.event, d.destination) e.event, d.destination, d.event_id as id, d.last_error as error, d.updated_at as at
          from deliveries d join ol_came e on e.row = d.event_row
          where d.workspace_id = ${ws} and d.status in ('dead', 'failed', 'retrying') order by 1, 2, d.updated_at desc`),
        await tx
          .select({
            destination: warehouseState.destination,
            through: warehouseState.scannedThrough,
            error: warehouseState.lastError,
          })
          .from(warehouseState)
          .where(eq(warehouseState.workspaceId, ws)),
      ] as const;
    });
    type Cell = {
      event: string;
      destination: string;
      sent: number;
      failed: number;
      waiting: number;
      unsure: number;
      held: { purposes: string[] | null; why: string; n: number }[];
      problem: { eventId: string; message: string | null; fix: string | null; at: string } | null;
    };
    const cells = new Map<string, Cell>();
    const cell = (event: string, destination: string) => {
      const k = JSON.stringify([event, destination]);
      return (
        cells.get(k) ??
        cells.set(k, { event, destination, sent: 0, failed: 0, waiting: 0, unsure: 0, held: [], problem: null }).get(k)!
      );
    };
    for (const r of went.rows) {
      const x = cell(r.event, r.destination);
      if (r.state !== "held") x[r.state] += r.n;
      else {
        const asked = /^consent not granted for (.+)$/.exec(r.why ?? "")?.[1];
        x.held.push({
          purposes: asked ? asked.split(", ") : null,
          why: SKIP_WORDS[r.why ?? ""] ?? r.why ?? "another copy of this event was delivered",
          n: r.n,
        });
      }
    }
    for (const r of failed.rows)
      cell(r.event, r.destination).problem = {
        eventId: r.id,
        message: r.error?.message ?? null,
        fix: r.error?.fix ?? null,
        at: new Date(r.at).toISOString(),
      };
    return c.json(
      answer<Reach>({
        days,
        events: came.rows.map((r) => ({ name: r.event, count: r.n, lastSeenAt: new Date(r.at).toISOString() })),
        cells: [...cells.values()],
        batches,
      }),
    );
  });

  return w;
}
