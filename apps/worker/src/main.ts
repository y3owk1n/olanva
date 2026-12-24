import { createServer } from "node:http";
import { hostname } from "node:os";
import { connect, diskRoom } from "@olanva/db";
import { catalogue } from "@olanva/catalogue";
import { Plugins } from "@olanva/plugins";
import { checkAlerts } from "./alerts.js";
import { checkDisk } from "./disk.js";
import { sendMarks } from "./lead-marks.js";
import { sendSummaries } from "./summaries.js";
import { evaluateWorkspace } from "./audiences/evaluate.js";
import { syncWorkspace } from "./audiences/sync.js";
import { queryWorkspace } from "./audiences/traits.js";
import {
  env,
  mailerFromEnv,
  outgoingFromEnv,
  publicUrlFromEnv,
  retentionFromEnv,
  s3FromEnv,
  secretKeyFromEnv,
} from "./env.js";
import { every, perClient } from "./loop.js";
import { pruneBlockedHosts, pruneEvents, pruneIngestDedup, pruneRollups, pruneWarehouseFiles } from "./maintenance.js";
import { expireExports, pollErasures, runPrivacy } from "./privacy.js";
import { startPulls } from "./sources.js";
import { pruneRawLog, startRawLogWriter } from "./rawlog.js";
import { systemClock } from "./routing/clock.js";
import { startDelivery } from "./routing/deliver.js";
import { applyReceipts } from "./routing/receipts.js";
import { rateReader } from "./rates.js";
import { streamLog } from "./log-stream.js";
import { runReplay } from "./routing/replay.js";
import { settleWorkspace } from "./routing/settle.js";
import { routeBatch } from "./routing/router.js";
import { VersionCache } from "./routing/versions.js";
import { loadWorkspace } from "./warehouse.js";

const key = secretKeyFromEnv();
const publicUrl = publicUrlFromEnv();
const out = outgoingFromEnv();
const keep = retentionFromEnv();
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
  perClient("late answers", versions, 4, (ws) => settleWorkspace(deps, ws), 5 * 60_000),
  every("replay", 2000, () => runReplay({ ...deps, s3, bucket })),
  // Within B104's 15 minutes for a profile, sooner for events. Few at once, as each holds what it loads in memory.
  perClient("warehouse loads", versions, 3, (ws) => loadWorkspace({ ...deps, s3, bucket }, ws)),
  // Apart, as an export can read for a long time and nobody's erasure waits for it.
  every("erasures", 2000, () => runPrivacy({ ...deps, s3, bucket }, "erase")),
  every("exports", 2000, () => runPrivacy({ ...deps, s3, bucket }, "export")),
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
  every("blocked hosts prune", 3_600_000, () => pruneBlockedHosts(db)),
  every("event prune", 3_600_000, () => pruneEvents(db, keep.events)),
  every("rollup prune", 3_600_000, () => pruneRollups(db, keep.rollups)),
  every("raw log prune", 3_600_000, () => pruneRawLog(s3, bucket, systemClock(), keep.raw)),
  every("warehouse files prune", 3_600_000, () => pruneWarehouseFiles(db, keep.raw)),
  // Each run checks what is due: audiences every 5 minutes, syncs every 15, queries on their schedule.
  // Two, as each keeps the database busy.
  perClient("audiences", versions, 2, (ws) => evaluateWorkspace(deps, ws)),
  perClient("audience syncs", versions, 4, (ws) => syncWorkspace(deps, ws)),
  perClient("trait queries", versions, 4, (ws) => queryWorkspace(deps, ws)),
  startPulls({ db, now: systemClock, secretKey: key, fetch: out.fetch }),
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
