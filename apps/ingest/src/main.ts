import { serve } from "@hono/node-server";
import { secretKey } from "@olanva/config";
import type { Server } from "node:http";
import { connect, health, stopWell } from "@olanva/db";
import { outgoing } from "@olanva/outgoing";
import { Plugins } from "@olanva/plugins";
import { createIngest, PRIVATE_RANGES } from "./app.js";

const url = process.env["DATABASE_URL"];
if (!url) {
  process.stderr.write("DATABASE_URL is not set\n");
  process.exit(1);
}
const port = Number(process.env["PORT"] ?? 8080);
const proxies = process.env["OLANVA_TRUSTED_PROXIES"]?.trim();
const trusted = !proxies
  ? PRIVATE_RANGES
  : proxies === "all"
    ? "all"
    : proxies
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
// Reads connector signing secrets (D19). Without it, connector webhooks are refused.
const key = process.env["OLANVA_SECRET_KEY"] ? secretKey(process.env["OLANVA_SECRET_KEY"]) : undefined;
const db = connect(url);
// The admin's plugins, with their browser parts where enabled (D30), kept in step (B235).
const plugins = new Plugins(db, { dir: process.env["OLANVA_PLUGIN_DIR"] ?? "plugins" });
await plugins.sync();
plugins.watch();
const perSource = Number(process.env["OLANVA_SOURCE_LIMIT"] || 0);
if (!(perSource >= 0)) {
  process.stderr.write("OLANVA_SOURCE_LIMIT is a number of events a second\n");
  process.exit(1);
}
let out;
try {
  out = outgoing(process.env["OLANVA_PRIVATE_HOSTS"]);
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
}
const app = createIngest(db, {
  cacheMs: 3_000,
  dropBots: true,
  perSource,
  ip: { trusted },
  fetch: out.fetch,
  ...(key && { secretKey: key }),
});
const healthy = health(db);
const server = serve(
  { fetch: async (req, env) => (await healthy(new URL(req.url).pathname)) ?? app.fetch(req, env), port },
  (info) => {
    process.stdout.write(`ingest listening on ${info.port}\n`);
  },
);
stopWell(server as Server, db, { drainMs: Number(process.env["OLANVA_DRAIN_MS"] ?? 0) });
