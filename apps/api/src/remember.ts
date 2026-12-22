import type { MiddlewareHandler } from "hono";
import type { Env } from "./context.js";

// B302: a page that counts a busy workspace's millions of events takes seconds. An answer that took
// longer than over is kept for a while and given to everyone in that workspace who asks the same, and
// those who ask while it is being worked out wait for it instead of asking again. A quick answer is
// never kept, so a small workspace always sees this moment. A change made in the workspace clears
// its answers here. Another api process has its own.
export type Remember = { over: number; keep: number };

const MOST = 500;
// Charts at work at once in one process, so they can't take every connection from the other pages.
const LANES = 4;

type Kept = { until: number; answer: Promise<string | null> };

// stamp: what an answer also depends on. One kept under another stamp is not given out.
export function remember({ over, keep }: Remember, stamp: (ws: string) => Promise<string>) {
  const clock = Date.now;
  const kept = new Map<string, Map<string, Kept>>();
  let busy = 0;
  const queue: (() => void)[] = [];
  const enter = () => (busy < LANES ? (busy++, Promise.resolve()) : new Promise<void>((go) => queue.push(go)));
  const leave = () => {
    const next = queue.shift();
    if (next) next();
    else busy--;
  };
  const answers: MiddlewareHandler<Env> = async (c, next) => {
    if (c.req.method !== "GET") return next();
    const ws = c.get("member").workspaceId;
    const mine = kept.get(ws) ?? kept.set(ws, new Map()).get(ws)!;
    const url = new URL(c.req.url);
    const key = `${url.pathname}${url.search}\n${await stamp(ws)}`;
    const had = mine.get(key);
    if (had && had.until > clock()) {
      const text = await had.answer;
      if (text !== null) return c.body(text, 200, { "content-type": "application/json" });
    }
    let done!: (text: string | null) => void;
    const x: Kept = { until: Infinity, answer: new Promise((r) => (done = r)) };
    mine.set(key, x);
    await enter();
    const began = performance.now();
    let text: string | null = null;
    try {
      await next();
      if (c.res.status === 200) text = await c.res.clone().text();
    } finally {
      leave();
      done(text);
      if (text !== null && performance.now() - began >= over) x.until = clock() + keep;
      else if (mine.get(key) === x) mine.delete(key);
      for (const [k, v] of mine) if (v.until <= clock() || mine.size > MOST) mine.delete(k);
      if (!mine.size && kept.get(ws) === mine) kept.delete(ws);
    }
  };
  const changes: MiddlewareHandler<Env> = async (c, next) => {
    await next();
    if (c.req.method !== "GET") kept.delete(c.get("member").workspaceId);
  };
  return { answers, changes };
}
