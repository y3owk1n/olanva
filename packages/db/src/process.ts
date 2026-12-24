import { statfs } from "node:fs/promises";
import type { Server } from "node:http";
import { sql } from "drizzle-orm";
import type { Db } from "./index.js";

// B392: the room on this machine's disk, in bytes. A container sees the disk that Docker keeps everything on, so
// it is the bundled database's and storage's too. It says nothing of a database that is somewhere else.
// slots: the share of the files it can hold that is still free. Small files can use these up first. Some disks have no such limit.
export type Room = { free: number; size: number; slots?: number };
export async function diskRoom(): Promise<Room> {
  const s = await statfs("/");
  return { free: s.bavail * s.bsize, size: s.blocks * s.bsize, ...(s.files > 0 && { slots: s.ffree / s.files }) };
}
// A tenth of it, or 20 GB on a big one. Time enough to do something.
export const wanted = (r: Room) => Math.min(r.size / 10, 20e9);
export const nearlyFull = (r: Room, spare = 1) => r.free < wanted(r) * spare || (r.slots ?? 1) < 0.1 * spare;

// How a server process of ours starts, answers for itself and stops, the same for each.

// B295: /healthz says the process runs, /readyz that it can do its work, which is when a load
// balancer should send it any. Neither says anything about the install.
export function health(db: Db): (path: string) => Promise<Response | undefined> {
  let stopping = false;
  process.once("SIGTERM", () => (stopping = true));
  process.once("SIGINT", () => (stopping = true));
  return async (path) => {
    if (path === "/healthz") return new Response("ok");
    if (path !== "/readyz") return undefined;
    if (stopping) return new Response("stopping", { status: 503 });
    const up = await Promise.race([
      db.execute(sql`select 1`).then(
        () => true,
        () => false,
      ),
      new Promise<false>((r) => setTimeout(r, 2_000, false).unref()),
    ]);
    return up ? new Response("ready") : new Response("the database can't be reached", { status: 503 });
  };
}

// B295: on a stop it takes no new connections, finishes the requests it has, and only then ends.
// drainMs: how long it still takes new ones, for a load balancer to notice /readyz.
export function stopWell(server: Server, db: Db, opts: { drainMs?: number; mostMs?: number } = {}): void {
  let once = false;
  const stop = async () => {
    if (once) return;
    once = true;
    setTimeout(() => process.exit(1), opts.mostMs ?? 25_000).unref();
    await new Promise((r) => setTimeout(r, opts.drainMs ?? 0));
    const closed = new Promise((r) => server.close(r));
    server.closeIdleConnections();
    // One kept open by its client ends with the answer it is waiting for.
    const idle = setInterval(() => server.closeIdleConnections(), 100);
    await closed;
    clearInterval(idle);
    await db.$client.end();
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
}
