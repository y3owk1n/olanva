import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { createAuth } from "@fluxwren/auth";
import { secretKey } from "@fluxwren/config";
import { connect } from "@fluxwren/db";
import { catalogue } from "@fluxwren/destinations";
import { applyBlocks, PluginIndex, Plugins } from "@fluxwren/plugins";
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
try {
  key = secretKey(process.env["FW_SECRET_KEY"]);
} catch (err) {
  process.stderr.write(`${(err as Error).message}\n`);
  process.exit(1);
}
const db = connect(env("DATABASE_URL"));
// The admin's plugins (D30), kept in step without a restart (B235), and whether each loaded.
const registry = process.env["FW_NPM_REGISTRY"];
const plugins = new Plugins(db, { dir: process.env["FW_PLUGIN_DIR"] ?? "plugins", ...(registry && { registry }) });
await plugins.sync();
plugins.watch();
// The plugin index (D37), read every 45 seconds so a block lands within a minute. Its blocks reach every process through the plugins
// table (B240). A failed read keeps the last copy.
const indexSource = process.env["FW_PLUGIN_INDEX"];
const index = indexSource ? new PluginIndex(indexSource) : undefined;
if (index) {
  const read = () =>
    index
      .refresh()
      .then(() => applyBlocks(db, index))
      .then(() => plugins.sync())
      .catch((err) => process.stderr.write(`plugin index not read: ${err instanceof Error ? err.message : String(err)}\n`));
  await read();
  setInterval(read, 45_000).unref();
}
const publicUrl = env("FW_PUBLIC_URL");
const auth = createAuth({ pool: db.$client, secret: env("FW_AUTH_SECRET"), baseURL: publicUrl });
const collectorUrl = process.env["FW_COLLECTOR_URL"];
const consoleDir = join(dirname(createRequire(import.meta.url).resolve("@fluxwren/console/package.json")), "dist");
const app = createApi({ db, auth, catalogue, plugins, ...(registry && { registry }), ...(index && { index }), secretKey: key, publicUrl, now: () => new Date(), tail: new Tail(db), consoleDir, mail: !!process.env["FW_SMTP_URL"], rollupDays: Number(process.env["FW_ROLLUP_DAYS"] ?? 90), ...(collectorUrl ? { collectorUrl } : {}) });
const port = Number(process.env["PORT"] ?? 8080);
serve({ fetch: app.fetch, port }, (info) => process.stdout.write(`api listening on ${info.port}\n`));
