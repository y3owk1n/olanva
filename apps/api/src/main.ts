import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { createAuth, ssoFromEnv } from "@olanva/auth";
import { PRIVATE_RANGES } from "@olanva/cookies";
import { address, days, secretKey } from "@olanva/config";
import type { Server } from "node:http";
import { connect, diskRoom, health, stopWell } from "@olanva/db";
import { catalogue } from "@olanva/catalogue";
import { outgoing, type Outgoing } from "@olanva/outgoing";
import { applyBlocks, checkUpdates, PluginIndex, Plugins } from "@olanva/plugins";
import { createApi } from "./app.js";
import { Tail } from "./tail.js";

function env(name: string): string {
  const v = process.env[name];
  if (!v) {
    process.stderr.write(`${name} is not set\n`);
    process.exit(1);
  }
  return v;
}

let key: Buffer;
let publicUrl: string;
let out: Outgoing;
let rollupDays: number;
try {
  key = secretKey(process.env["OLANVA_SECRET_KEY"]);
  publicUrl = address("OLANVA_PUBLIC_URL", env("OLANVA_PUBLIC_URL"), true);
  out = outgoing(process.env["OLANVA_PRIVATE_HOSTS"]);
  rollupDays = days("OLANVA_ROLLUP_DAYS", process.env["OLANVA_ROLLUP_DAYS"], 1);
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
}
const db = connect(env("DATABASE_URL"));
// The admin's plugins (D30), kept in step without a restart (B235), and whether each loaded.
const plugins = new Plugins(db, { dir: process.env["OLANVA_PLUGIN_DIR"] ?? "plugins" });
await plugins.sync();
plugins.watch();
// The plugin index (D37), read every 45 seconds so a block lands within a minute. Its blocks reach every process through the plugins
// table (B240). A failed read keeps the last copy.
const indexSource = process.env["OLANVA_PLUGIN_INDEX"];
const index = indexSource ? new PluginIndex(indexSource) : undefined;
if (index) {
  const read = () =>
    index
      .refresh()
      .then(() => applyBlocks(db, index))
      .then(() => plugins.sync())
      .catch((err) =>
        process.stderr.write(`plugin index not read: ${err instanceof Error ? err.message : String(err)}\n`),
      );
  await read();
  setInterval(read, 45_000).unref();
}
// B289: newer versions, looked for now and once a day.
const lookForUpdates = () =>
  checkUpdates(db, { now: () => new Date(), fetch: out.fetch, ...(index && { index }) }).catch((err) =>
    process.stderr.write(`plugin updates not read: ${err instanceof Error ? err.message : String(err)}\n`),
  );
void lookForUpdates();
setInterval(lookForUpdates, 86_400_000).unref();
let sso;
try {
  sso = ssoFromEnv(process.env);
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
}
const sessionHours = Number(process.env["OLANVA_SESSION_HOURS"] ?? 168);
if (!(sessionHours >= 1 && sessionHours <= 24 * 90)) {
  process.stderr.write("OLANVA_SESSION_HOURS is from 1 to 2160\n");
  process.exit(1);
}
const auth = createAuth({
  pool: db.$client,
  secret: env("OLANVA_AUTH_SECRET"),
  baseURL: publicUrl,
  sessionHours,
  ...(sso && { sso }),
});
const proxies = process.env["OLANVA_TRUSTED_PROXIES"]?.trim();
// "all" is for a collector behind a platform. Here it would let anyone say which address they are at.
const ip = {
  trusted:
    !proxies || proxies === "all"
      ? PRIVATE_RANGES
      : proxies
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
};
// One that can't be used is left out, as events still arrive without it (B387).
let collectorUrl: string | undefined;
try {
  const v = process.env["OLANVA_COLLECTOR_URL"];
  if (v) collectorUrl = address("OLANVA_COLLECTOR_URL", v);
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
}
const consoleDir = join(dirname(createRequire(import.meta.url).resolve("@olanva/console/package.json")), "dist");
const metricsToken = process.env["OLANVA_METRICS_TOKEN"];
const app = createApi({
  db,
  auth,
  ip,
  sessionHours,
  ...(metricsToken && { metricsToken }),
  ...(sso && { sso }),
  catalogue,
  plugins,
  ...(index && { index }),
  secretKey: key,
  publicUrl,
  now: () => new Date(),
  ...out,
  disk: diskRoom,
  tail: new Tail(db),
  remember: { over: 1_000, keep: 5 * 60_000 },
  consoleDir,
  mail: !!process.env["OLANVA_SMTP_URL"],
  rollupDays,
  ...(collectorUrl ? { collectorUrl } : {}),
});
const port = Number(process.env["PORT"] ?? 8080);
const healthy = health(db);
const server = serve(
  { fetch: async (req, env) => (await healthy(new URL(req.url).pathname)) ?? app.fetch(req, env), port },
  (info) => process.stdout.write(`api listening on ${info.port}\n`),
);
stopWell(server as Server, db, { drainMs: Number(process.env["OLANVA_DRAIN_MS"] ?? 0) });
