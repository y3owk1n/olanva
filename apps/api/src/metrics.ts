import { createHash, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { asSystem, type Db, type Room } from "@olanva/db";

const hash = (s: string) => createHash("sha256").update(s).digest();

// B304: what is waiting, for the monitoring a team has already. Numbers for the whole install, in the
// format Prometheus reads. No workspace, person or tool is named.
export function metrics(db: Db, token: string, disk?: () => Promise<Room>): MiddlewareHandler {
  return async (c) => {
    const given = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1] ?? "";
    if (!timingSafeEqual(hash(given), hash(token))) return c.text("a bearer token is needed\n", 401);
    const [r] = (
      await asSystem(db, (tx) =>
        tx.execute<Record<string, number | null>>(sql`select
          (select count(*)::int from ingest_queue) as events_waiting,
          (select extract(epoch from now() - received_at)::float8 from ingest_queue order by id limit 1) as events_oldest_seconds,
          (select count(*)::int from raw_outbox) as raw_log_waiting,
          (select count(*)::int from deliveries where status in ('pending', 'retrying') and path = 'server') as deliveries_waiting,
          (select count(*)::int from deliveries where status = 'retrying' and path = 'server') as deliveries_retrying,
          (select count(*)::int from alerts where closed_at is null) as alerts_open`),
      )
    ).rows;
    const HELP: Record<string, string> = {
      events_waiting: "Events collected and not yet routed.",
      events_oldest_seconds: "How long the next event in line has waited.",
      raw_log_waiting: "Events not yet written to the raw log.",
      deliveries_waiting: "Deliveries still to send, retries among them.",
      deliveries_retrying: "Deliveries that failed and will be tried again.",
      alerts_open: "Alerts raised and not over.",
    };
    const room = await disk?.();
    if (room) {
      Object.assign(r!, { disk_free_bytes: room.free, disk_size_bytes: room.size });
      HELP["disk_free_bytes"] = "The room left on the server's disk.";
      HELP["disk_size_bytes"] = "The size of the server's disk.";
    }
    const text = Object.entries(HELP)
      .map(([k, help]) => `# HELP olanva_${k} ${help}\n# TYPE olanva_${k} gauge\nolanva_${k} ${r![k] ?? 0}\n`)
      .join("");
    return c.body(text, 200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
  };
}
