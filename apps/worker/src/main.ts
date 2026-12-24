import { createServer } from "node:http";
import { hostname } from "node:os";
import { connect, diskRoom } from "@olanva/db";
import { catalogue } from "@olanva/catalogue";
import { Plugins } from "@olanva/plugins";
import { checkAlerts } from "./alerts.js";
import { checkDisk } from "./disk.js";
import { sendMarks } from "./lead-marks.js";
import { sendSummaries } from "./summaries.js";
import { evaluateAudiences } from "./audiences/evaluate.js";
import { syncAudiences } from "./audiences/sync.js";
import { runTraitQueries } from "./audiences/traits.js";
import { env, mailerFromEnv, outgoingFromEnv, publicUrlFromEnv, s3FromEnv, secretKeyFromEnv } from "./env.js";
import { every } from "./loop.js";
import { pruneEvents, pruneIngestDedup, pruneRollups } from "./maintenance.js";
import { expireExports, pollErasures, runPrivacy } from "./privacy.js";
import { pullSources } from "./sources.js";
import { pruneRawLog, startRawLogWriter } from "./rawlog.js";
import { systemClock } from "./routing/clock.js";
import { startDelivery } from "./routing/deliver.js";
import { applyReceipts } from "./routing/receipts.js";
import { rateReader } from "./rates.js";
import { streamLog } from "./log-stream.js";
import { runReplay } from "./routing/replay.js";
import { settleRequests } from "./routing/settle.js";
import { routeBatch } from "./routing/router.js";
import { VersionCache } from "./routing/versions.js";
import { runWarehouses } from "./warehouse.js";

const key = secretKeyFromEnv();
const publicUrl = publicUrlFromEnv();
const out = outgoingFromEnv();
const retentionDays = Number(process.env["OLANVA_EVENT_RETENTION_DAYS"] ?? 90);
const rollupDays = Number(process.env["OLANVA_ROLLUP_DAYS"] ?? 90);
const rawDays = Number(process.env["OLANVA_RAW_RETENTION_DAYS"] ?? 90);
const db = connect(env("DATABASE_URL"));
// The admin's plugins (D30), before anything routes or syncs, then kept in step (B235).
const plugins = new Plugins(db, { dir: process.env["OLANVA_PLUGIN_DIR"] ?? "plugins" });
await plugins.sync();
plugins.watch();
const versions = new VersionCache(db);
await versions.refresh();
const deps = { db, versions, catalogue, now: systemClock, secretKey: key, ...out };
const mail = mailerFromEnv();

const s3 = s3FromEnv();
const bucket = env("S3_BUCKET");
// Routing comes round every quarter of a second, unless this process is stuck or can't reach Postgres.
const routing = every("routing", 250, () => routeBatch(deps));
const loops = [
  startRawLogWriter({ db, s3, bucket, instance: hostname() }),
  // A publish routes within 10 seconds (B37 allows 60).
  every("config refresh", 10_000, () => versions.refresh()),
  routing,
  startDelivery(deps),
  every("receipts", 5000, async () => void (await applyReceipts(db, systemClock()))),
  every("late answers", 5 * 60_000, () => settleRequests(deps)),
  every("replay", 2000, () => runReplay({ ...deps, s3, bucket })),
  // Within B104's 15 minutes for a profile, sooner for events.
  every("warehouse loads", 60_000, () => runWarehouses({ ...deps, s3, bucket })),
  every("privacy requests", 2000, () => runPrivacy({ ...deps, s3, bucket })),
  every("erasure status", 3_600_000, () => pollErasures(deps)),
  every("export expiry", 3_600_000, () => expireExports(db)),
  every("alerts", 60_000, () =>
    checkAlerts({
      db,
      now: systemClock,
      secretKey: key,
      publicUrl,
      fetch: out.fetch,
      ...(mail ? { mail } : {}),
    }),
  ),
  every("disk", 10 * 60_000, () =>
    checkDisk({ db, now: systemClock, disk: diskRoom, publicUrl, ...(mail ? { mail } : {}) }),
  ),
  every(
    "exchange rates",
    5 * 60_000,
    rateReader({ db, now: systemClock, url: process.env["OLANVA_RATES_URL"] || undefined }),
  ),
  every("security log", 5000, () => streamLog({ db, now: systemClock, secretKey: key, fetch: out.fetch })),
  every("marked leads", 15_000, () => sendMarks({ db, now: systemClock })),
  every(
    "weekly summaries",
    5000,
    async () =>
      void (await sendSummaries({
        db,
        now: systemClock,
        secretKey: key,
        publicUrl,
        fetch: out.fetch,
        ...(mail ? { mail } : {}),
      })),
  ),
  every("dedup prune", 3_600_000, async () => void (await pruneIngestDedup(db))),
  every("event prune", 3_600_000, () => pruneEvents(db, retentionDays)),
  every("rollup prune", 3_600_000, () => pruneRollups(db, rollupDays)),
  every("raw log prune", 3_600_000, () => pruneRawLog(s3, bucket, systemClock(), rawDays)),
  // Each run checks what is due: audiences every 5 minutes, syncs every 15, queries on their schedule.
  every("audiences", 60_000, () => evaluateAudiences(deps)),
  every("audience syncs", 60_000, () => syncAudiences(deps)),
  every("trait queries", 60_000, () => runTraitQueries(deps)),
  every(
    "source pulls",
    60_000,
    async () => void (await pullSources({ db, now: systemClock, secretKey: key, fetch: out.fetch })),
  ),
];

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void Promise.all(loops.map((l) => l.stop())).then(() => process.exit(0)));
}
// B295: the worker takes no requests, so its health is on a port of its own, when it is given one.
const port = Number(process.env["PORT"] || 0);
if (port)
  createServer((req, res) => {
    const known = req.url === "/healthz" || req.url === "/readyz";
    const well = Date.now() - routing.ranAt() < 120_000;
    res
      .writeHead(!known ? 404 : well ? 200 : 503)
      .end(!known ? "" : well ? "ok" : "routing has not come round for two minutes");
  }).listen(port);
process.stdout.write("worker started\n");
