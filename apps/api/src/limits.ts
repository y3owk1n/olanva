import { bodyLimit } from "hono/body-limit";

// B394: how much one request may bring, as all of it is held in memory. Anyone can send one, signed in or not, so
// a file that may be larger is let past the first limit and meets the second once it is known who sends it.
const MB = 1024 * 1024;
const FILES = /^\/api\/v1\/(w\/[^/]+\/(imports|spend)(\/preview)?|plugins\/file(\/inspect)?)$/;
const limit = (most: number) =>
  bodyLimit({
    maxSize: most * MB,
    onError: (c) => c.json({ error: { message: `That is too much at once. ${most} MB is the most` } }, 413),
  });

const small = limit(2);
export const beforeSignIn: typeof small = (c, next) => (FILES.test(c.req.path) ? next() : small(c, next));
export const signedIn = limit(64);

// What Postgres answers to an id that isn't one, a day no month has, a number too long or a character it can't hold.
const ODD = new Set(["22P02", "22P05", "22021", "22007", "22008", "22003"]);
export function oddInput(err: Error): string | undefined {
  const why = (err.cause ?? err) as { code?: unknown; message?: string };
  return typeof why.code === "string" && ODD.has(why.code) ? (why.message ?? why.code) : undefined;
}
