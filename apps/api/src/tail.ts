import type { PoolClient } from "pg";
import type { Db } from "@fluxwren/db";
import { TAIL_CHANNEL, type TailSummary } from "@fluxwren/spec";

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
    return () => this.listeners.delete(l);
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
      return client;
    })();
    return this.client;
  }

  async close(): Promise<void> {
    const c = await this.client;
    this.client = undefined;
    c?.release();
  }
}
