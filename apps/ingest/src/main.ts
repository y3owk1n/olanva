import { serve } from "@hono/node-server";
import { secretKey } from "@olanva/config";
import { connect } from "@olanva/db";
import { Plugins } from "@olanva/plugins";
import { createIngest, PRIVATE_RANGES } from "./app.js";

const url = process.env["DATABASE_URL"];
if (!url) {
  process.stderr.write("DATABASE_URL is not set\n");
  process.exit(1);
}
const port = Number(process.env["PORT"] ?? 8080);
const proxies = process.env["OLANVA_TRUSTED_PROXIES"]?.trim();
const trusted = !proxies ? PRIVATE_RANGES : proxies === "all" ? "all" : proxies.split(",").map((s) => s.trim()).filter(Boolean);
// Reads connector signing secrets (D19). Without it, connector webhooks are refused.
const key = process.env["OLANVA_SECRET_KEY"] ? secretKey(process.env["OLANVA_SECRET_KEY"]) : undefined;
const db = connect(url);
// The admin's plugins, with their browser parts where enabled (D30), kept in step (B235).
const registry = process.env["OLANVA_NPM_REGISTRY"];
const plugins = new Plugins(db, { dir: process.env["OLANVA_PLUGIN_DIR"] ?? "plugins", ...(registry && { registry }) });
await plugins.sync();
plugins.watch();
serve({ fetch: createIngest(db, { ip: { trusted }, ...(key && { secretKey: key }) }).fetch, port }, (info) => {
  process.stdout.write(`ingest listening on ${info.port}\n`);
});
