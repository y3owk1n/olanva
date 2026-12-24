import type { VersionCache } from "./routing/versions.js";

// Runs work again at once while it finds something, else after the interval.
// ranAt: when it last came round, which says whether it is still working.
export function every(
  name: string,
  intervalMs: number,
  work: () => Promise<number | void>,
): { stop: () => Promise<void>; ranAt: () => number } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();
  let ran = Date.now();
  const run = async () => {
    try {
      while (!stopped && ((await work()) ?? 0) > 0) ran = Date.now();
      ran = Date.now();
    } catch (err) {
      process.stderr.write(`${name} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    }
    if (!stopped) timer = setTimeout(() => (running = run()), intervalMs);
  };
  running = run();
  return {
    ranAt: () => ran,
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}

// Works on several at once, such as one client each, so one that takes its time holds up no other (B400). One that
// found something goes again after the others have had their turn. What is waiting is looked up anew each interval.
export function eachOf<T>(
  name: string,
  { lanes, intervalMs }: { lanes: number; intervalMs: number },
  waiting: () => Promise<Map<string, T>>,
  work: (item: T) => Promise<number | void>,
): { stop: () => Promise<void> } {
  const busy = new Map<string, Promise<void>>();
  const queue = new Map<string, T>();
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const say = (err: unknown) =>
    void process.stderr.write(`${name} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  const run = async (key: string, item: T) => {
    try {
      if (((await work(item)) ?? 0) > 0) queue.set(key, item);
    } catch (err) {
      say(err);
    }
    busy.delete(key);
    fill();
  };
  const fill = () => {
    for (const [key, item] of queue) {
      if (stopped || busy.size >= lanes) return;
      queue.delete(key);
      busy.set(key, run(key, item));
    }
  };
  const look = async () => {
    try {
      const now = await waiting();
      for (const key of queue.keys()) if (!now.has(key)) queue.delete(key);
      // One that waits already keeps its place.
      for (const [key, item] of now) if (!busy.has(key)) queue.set(key, item);
      fill();
    } catch (err) {
      say(err);
    }
    if (!stopped) timer = setTimeout(() => (looking = look()), intervalMs);
  };
  let looking = look();
  return {
    stop: async () => {
      stopped = true;
      clearTimeout(timer);
      await looking;
      await Promise.all(busy.values());
    },
  };
}

// The same for every client, once a minute.
export const perClient = (
  name: string,
  versions: VersionCache,
  lanes: number,
  work: (ws: string) => Promise<number | void>,
  intervalMs = 60_000,
) =>
  eachOf(
    name,
    { lanes, intervalMs },
    async () => {
      await versions.refresh();
      return new Map(versions.workspaces().map((ws) => [ws, ws]));
    },
    work,
  );

// The same once over. Returns how much was found in all.
export async function allOf<T>(items: T[], work: (item: T) => Promise<number | void>, lanes = 1): Promise<number> {
  const left = [...items];
  let found = 0;
  const lane = async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) {
      const n = (await work(item)) ?? 0;
      found += n;
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  return found;
}
