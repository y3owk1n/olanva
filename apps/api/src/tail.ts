import type { Db } from "@olanva/db";
import { TAIL_CHANNEL, TAIL_LOCK, type TailSummary } from "@olanva/spec";

type Listener = { ws: string; send: (e: TailSummary) => void };

// One LISTEN connection for the process, fanned out to subscribers of their own workspace only (B140).
export class Tail {
  // Settles once it listens, with what lets go of the connection.
  private open: Promise<() => void> | undefined;
  private listeners = new Set<Listener>();

  constructor(private db: Db) {}

  async subscribe(ws: string, send: (e: TailSummary) => void): Promise<() => void> {
    const l = { ws, send };
    this.listeners.add(l);
    const leave = () => {
      this.listeners.delete(l);
      // With nobody left, the collector is spared telling of every event.
      if (!this.listeners.size) void this.close();
    };
    try {
      await this.listen();
    } catch (err) {
      leave();
      throw err;
    }
    return leave;
  }

  private listen(): Promise<() => void> {
    if (this.open) return this.open;
    const forget = () => {
      if (this.open === mine) this.open = undefined;
    };
    const mine: Promise<() => void> = this.connect(() => {
      forget();
      this.again();
    });
    mine.catch(forget);
    return (this.open = mine);
  }

  // B398: the database was away. Those still watching go on once it is back.
  private again(): void {
    if (this.listeners.size) this.listen().catch(() => setTimeout(() => this.again(), 1_000).unref());
  }

  private async connect(lost: () => void): Promise<() => void> {
    const client = await this.db.$client.connect();
    let gone = false;
    // Closed and not handed back, as it holds the lock and listens.
    const drop = () => {
      if (!gone) client.release(true);
      gone = true;
    };
    client.on("notification", (msg) => {
      if (msg.channel !== TAIL_CHANNEL || !msg.payload) return;
      const e = JSON.parse(msg.payload) as TailSummary;
      for (const l of this.listeners) if (l.ws === e.ws) l.send(e);
    });
    client.on("error", () => {
      if (gone) return;
      drop();
      lost();
    });
    try {
      await client.query(`listen ${TAIL_CHANNEL}`);
      await client.query("select pg_advisory_lock_shared($1, $2)", [...TAIL_LOCK]);
    } catch (err) {
      drop();
      throw err;
    }
    return drop;
  }

  async close(): Promise<void> {
    // Let go of first, so one who comes meanwhile gets a connection of their own.
    const open = this.open;
    this.open = undefined;
    (await open?.catch(() => undefined))?.();
  }
}
