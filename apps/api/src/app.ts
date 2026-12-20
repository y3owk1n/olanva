import { isAPIError } from "better-auth/api";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { actor } from "./actor.js";
import { ApiError, type ApiDeps, type Env } from "./context.js";
import { installPage } from "./checklist.js";
import { routes } from "./routes.js";

export function createApi(deps: ApiDeps) {
  const app = new Hono<Env>();
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json({ error: { message: err.message, ...(err.issues ? { issues: err.issues } : {}) } }, err.status);
    // Better Auth's own refusals, such as a user that already exists.
    if (isAPIError(err)) return c.json({ error: { message: err.body?.message ?? err.message } }, err.statusCode as ContentfulStatusCode);
    process.stderr.write(`${c.req.method} ${c.req.path} failed: ${err.stack ?? err.message}\n`);
    return c.json({ error: { message: "something went wrong on the server" } }, 500);
  });
  app.on(["GET", "POST"], "/api/auth/*", (c) => deps.auth.handler(c.req.raw));
  app.route("/", installPage(deps));
  app.use("/api/v1/*", actor(deps));
  app.route("/api/v1", routes(deps));
  return app;
}
