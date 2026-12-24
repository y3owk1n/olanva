import { packed, packedKit } from "@olanva/plugins";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { isAPIError } from "better-auth/api";
import { Hono } from "hono";
import { compress } from "hono/compress";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { assistant } from "./assistant.js";
import { signIn } from "./accounts.js";
import { actor } from "./actor.js";
import { ApiError, type ApiDeps, type Env } from "./context.js";
import { installPage } from "./checklist.js";
import { firstAccount } from "./first-account.js";
import { headers } from "./guard.js";
import { beforeSignIn, oddInput, signedIn } from "./limits.js";
import { metrics } from "./metrics.js";
import { routes } from "./routes.js";
import { framedBy, openShare } from "./shares.js";

export function createApi(deps: ApiDeps) {
  const app = new Hono<Env>();
  app.onError((err, c) => {
    if (err instanceof ApiError)
      return c.json(
        {
          error: {
            message: err.message,
            ...(err.issues ? { issues: err.issues } : {}),
            ...(err.code && { code: err.code }),
          },
        },
        err.status,
      );
    // Better Auth's own refusals, such as a user that already exists.
    if (isAPIError(err))
      return c.json({ error: { message: err.body?.message ?? err.message } }, err.statusCode as ContentfulStatusCode);
    const odd = oddInput(err);
    if (odd) {
      // Said in the log too, as a mistake of ours can look the same.
      process.stderr.write(`${c.req.method} ${c.req.path} refused: ${odd}\n`);
      return c.json({ error: { message: "Something in the request can't be read. Check what was sent" } }, 400);
    }
    process.stderr.write(`${c.req.method} ${c.req.path} failed: ${err.stack ?? err.message}\n`);
    return c.json({ error: { message: "something went wrong on the server" } }, 500);
  });
  app.use("*", headers(deps.publicUrl));
  app.use("/api/*", beforeSignIn);
  // Not the live view, which it knows to leave alone.
  app.use("*", compress());
  app.on(["GET", "POST"], "/api/auth/*", signIn(deps));
  app.route("/api", firstAccount(deps));
  if (deps.metricsToken) app.get("/metrics", metrics(deps.db, deps.metricsToken, deps.disk));
  app.route("/", installPage(deps));
  app.route("/api/v1/share", openShare(deps));
  app.use("/api/v1/*", actor(deps), signedIn);
  app.route("/api/v1", routes(deps));
  app.route(
    "/",
    assistant(deps, (req) => app.fetch(req)),
  );
  // B291, B388: open to anyone, as they are this repo's own code.
  for (const [name, pack] of [
    ["plugin-kit", packedKit],
    ["server", () => packed(createRequire(import.meta.url).resolve("@olanva/server"))],
  ] as const)
    app.get(`/${name}.tgz`, async (c) =>
      c.body(new Uint8Array(await pack()), 200, { "content-type": "application/gzip", "cache-control": "no-cache" }),
    );
  if (deps.consoleDir) {
    const dir = deps.consoleDir;
    app.use(
      "/assets/*",
      serveStatic({
        root: dir,
        precompressed: true,
        onFound: (_, c) => c.header("cache-control", "public, max-age=31536000, immutable"),
      }),
    );
    // One from an older build. The shell in its place would be read as a script.
    app.get("/assets/*", (c) => c.text("no such file", 404));
    // The console routes in the browser, so any other page gets its shell.
    app.get("*", async (c) => {
      if (c.req.path.startsWith("/api/")) return c.json({ error: { message: "no such route" } }, 404);
      c.header("cache-control", "no-cache");
      // A client's link is for whoever has it, and no search engine.
      if (c.req.path.startsWith("/s/")) {
        c.header("x-robots-tag", "noindex, nofollow");
        const site = await framedBy(deps, c.req.path.split("/")[2] ?? "");
        if (site) c.set("framedBy", site);
      }
      // B305: in the look they picked from the first moment, so it never flashes the other.
      const look = /(?:^|;\s*)ol_look=(light|dark)(?:;|$)/.exec(c.req.header("cookie") ?? "")?.[1] ?? "";
      return c.html(
        (await readFile(join(dir, "index.html"), "utf8")).replace(
          '<html lang="en" class="">',
          `<html lang="en" class="${look}">`,
        ),
      );
    });
  }
  return app;
}
