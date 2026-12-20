import { serve } from "@hono/node-server";
import { createAuth } from "@fluxwren/auth";
import { secretKey } from "@fluxwren/config";
import { connect } from "@fluxwren/db";
import { catalogue } from "@fluxwren/destinations";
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
const publicUrl = env("FW_PUBLIC_URL");
const auth = createAuth({ pool: db.$client, secret: env("FW_AUTH_SECRET"), baseURL: publicUrl });
const collectorUrl = process.env["FW_COLLECTOR_URL"];
const app = createApi({ db, auth, catalogue, secretKey: key, publicUrl, now: () => new Date(), tail: new Tail(db), ...(collectorUrl ? { collectorUrl } : {}) });
const port = Number(process.env["PORT"] ?? 8080);
serve({ fetch: app.fetch, port }, (info) => process.stdout.write(`api listening on ${info.port}\n`));
