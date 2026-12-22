import type { PoolClient } from "pg";
import type { Db } from "@olanva/db";
import { TAIL_CHANNEL, TAIL_LOCK, type TailSummary } from "@olanva/spec";

type Listener = { ws: string; send: (e: TailSummary) => void };

// One LISTEN connection for the process, fanned out to subscribers of their own workspace only (B140).
export class Tail {
  private client: Promise<PoolClient> | undefined;
  private listeners = new Set<Listener>();

  constructor(private db: Db) {}

  async subscribe(ws: string, send: (e: TailSummary) => void): Promise<() => void> {
    const l = { ws, send };
    this.listeners.add(l);
    await this.listen();
    return () => {
      this.listeners.delete(l);
      // With nobody left, the collector is spared telling of every event.
      if (!this.listeners.size) void this.close();
    };
  }

  private listen(): Promise<PoolClient> {
    this.client ??= (async () => {
      const client = await this.db.$client.connect();
      client.on("notification", (msg) => {
        if (msg.channel !== TAIL_CHANNEL || !msg.payload) return;
        const e = JSON.parse(msg.payload) as TailSummary;
        for (const l of this.listeners) if (l.ws === e.ws) l.send(e);
      });
      client.on("error", () => {
        this.client = undefined;
      });
      await client.query(`listen ${TAIL_CHANNEL}`);
      await client.query("select pg_advisory_lock_shared($1, $2)", [...TAIL_LOCK]);
      return client;
    })();
    return this.client;
  }

  async close(): Promise<void> {
    // Let go of first, so one who comes meanwhile gets a connection of their own.
    const open = this.client;
    this.client = undefined;
    const c = await open;
    // Closed and not handed back, as it holds the lock and listens.
    c?.release(true);
  }
}
