import { PRIVATE_RANGES } from "@olanva/cookies";
import type { Db } from "@olanva/db";
import { startIntake } from "@olanva/intake";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { consentRoutes } from "./consent.js";
import { type Deps, type IngestOptions, Pace } from "./deps.js";
import { eventRoutes } from "./events.js";
import { hookRoutes } from "./hooks.js";
import { hostRoutes } from "./hosts.js";
import { linkRoutes } from "./links.js";
import { receiptRoutes } from "./receipts.js";
import { scriptRoutes } from "./script.js";
import { taggerRoutes } from "./tagger.js";

export { PRIVATE_RANGES };

// Segment's limits: 500 KB a batch.
const MAX_BATCH_BYTES = 500 * 1024;

export function createIngest(db: Db, opts: IngestOptions = {}): Hono {
  const deps: Deps = {
    ...startIntake(db, opts),
    ip: opts.ip ?? { trusted: PRIVATE_RANGES },
    dropBots: opts.dropBots ?? false,
    fetch: opts.fetch ?? fetch,
    ...(opts.perSource && { pace: new Pace(opts.perSource) }),
    ...(opts.secretKey && { secretKey: opts.secretKey }),
  };
  const app = new Hono();
  hostRoutes(app, deps);
  scriptRoutes(app, deps);
  linkRoutes(app, deps);

  app.use("/v1/*", bodyLimit({ maxSize: MAX_BATCH_BYTES, onError: (c) => c.json({ error: "batch too large" }, 413) }));
  // Proxies in front (Vercel caches by cache-control) must not cache event posts.
  // Responses may set or carry identity, so nothing may keep them (B13).
  app.post("/v1/*", async (c, next) => {
    await next();
    c.header("cache-control", "private, no-store");
  });
  hookRoutes(app, deps);
  consentRoutes(app, deps);
  receiptRoutes(app, deps);
  taggerRoutes(app, deps);
  eventRoutes(app, deps);
  return app;
}
