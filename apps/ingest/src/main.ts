import { serve } from "@hono/node-server";
import { connect } from "@fluxwren/db";
import { createIngest, PRIVATE_RANGES } from "./app.js";

const url = process.env["DATABASE_URL"];
if (!url) {
  process.stderr.write("DATABASE_URL is not set\n");
  process.exit(1);
}
const port = Number(process.env["PORT"] ?? 8080);
const proxies = process.env["FW_TRUSTED_PROXIES"]?.trim();
const trusted = !proxies ? PRIVATE_RANGES : proxies === "all" ? "all" : proxies.split(",").map((s) => s.trim()).filter(Boolean);
serve({ fetch: createIngest(connect(url), { ip: { trusted } }).fetch, port }, (info) => {
  process.stdout.write(`ingest listening on ${info.port}\n`);
});
