import { serve } from "@hono/node-server";
import { connect } from "@fluxwren/db";
import { createIngest } from "./app.js";

const url = process.env["DATABASE_URL"];
if (!url) {
  process.stderr.write("DATABASE_URL is not set\n");
  process.exit(1);
}
const port = Number(process.env["PORT"] ?? 8080);
serve({ fetch: createIngest(connect(url)).fetch, port }, (info) => {
  process.stdout.write(`ingest listening on ${info.port}\n`);
});
