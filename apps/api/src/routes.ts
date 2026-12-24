// Every route of the admin API, by what it is about. A page of the console has its own file beside this one.
import { asSystem } from "@olanva/db";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { accountRoutes } from "./accounts.js";
import { workspace } from "./actor.js";
import { adCostRoutes } from "./ad-costs.js";
import { alertRoutes } from "./alerts.js";
import { attentionRoutes } from "./attention.js";
import { audienceRoutes } from "./audiences.js";
import { auditRoutes } from "./audit.js";
import { catalogueRoutes } from "./catalogue.js";
import { checklistRoutes } from "./checklist.js";
import { connectionRoutes } from "./connections.js";
import type { ApiDeps, Env } from "./context.js";
import { eventRoutes } from "./events.js";
import { goalRoutes } from "./goals.js";
import { groupRoutes } from "./groups.js";
import { healthRoutes } from "./health.js";
import { importRoutes } from "./imports.js";
import { insightRoutes } from "./insights.js";
import { keyRoutes } from "./keys.js";
import { landingRoutes } from "./landing.js";
import { leadRoutes } from "./leads.js";
import { linkRoutes } from "./links.js";
import { memberRoutes } from "./members.js";
import { moneyRoutes } from "./money.js";
import { offlineRoutes } from "./offline.js";
import { overviewRoutes } from "./overview.js";
import { pageTestRoutes } from "./page-tests.js";
import { peopleRoutes } from "./people.js";
import { pluginRoutes } from "./plugins.js";
import { privacyRoutes } from "./privacy.js";
import { profileRoutes } from "./profiles.js";
import { publishRoutes } from "./publishing.js";
import { reachRoutes } from "./reach.js";
import { remember } from "./remember.js";
import { replayRoutes } from "./replays.js";
import { ruleRoutes } from "./rules.js";
import { settingRoutes } from "./settings.js";
import { setupRoutes } from "./setups.js";
import { shareRoutes } from "./shares.js";
import { sourceSetupRoutes } from "./source-setup.js";
import { sourceRoutes } from "./sources.js";
import { summaryRoutes } from "./summary.js";
import { taggerRoutes } from "./tagger.js";
import { warehouseRoutes } from "./warehouse.js";
import { workspaceRoutes } from "./workspaces.js";

export function routes(deps: ApiDeps) {
  const api = new Hono<Env>();
  api.route("/", accountRoutes(deps));
  api.route("/", catalogueRoutes(deps));
  api.route("/", workspaceRoutes(deps));
  api.route("/", pluginRoutes(deps));
  api.route("/", overviewRoutes(deps));
  api.route("/", groupRoutes(deps));
  api.route("/", ruleRoutes(deps));
  const w = new Hono<Env>();
  w.use("*", workspace(deps));
  if (deps.remember) {
    // An erasure is done by the worker, after the request that asked for it. What was kept from before
    // it still holds the person, so it isn't given out after (B91).
    const { answers, changes } = remember(deps.remember, async (ws) => {
      const [r] = (
        await asSystem(deps.db, (tx) =>
          tx.execute<{ at: string | null }>(
            sql`select max(updated_at)::text as at from privacy_requests where workspace_id = ${ws} and kind = 'erase' and status = 'done'`,
          ),
        )
      ).rows;
      return r?.at ?? "";
    });
    w.use("*", changes);
    for (const page of [
      "performance",
      "breakdown",
      "campaign",
      "returning",
      "heard",
      "helped",
      "worth",
      "times",
      "journeys",
      "landing-pages",
      "page-tests",
      "goals",
      "companies",
      "companies/people",
      "reach",
      "health",
      "matching",
      "event-names",
      "trait-names",
    ])
      w.use(`/${page}`, answers);
  }
  w.route("/", publishRoutes(deps));
  w.route("/", settingRoutes(deps));
  w.route("/", memberRoutes(deps));
  w.route("/", connectionRoutes(deps));
  w.route("/", sourceSetupRoutes(deps));
  w.route("/", keyRoutes(deps));
  w.route("/", auditRoutes());
  w.route("/", eventRoutes(deps));
  w.route("/", reachRoutes(deps));
  w.route("/", healthRoutes(deps));
  w.route("/", replayRoutes(deps));
  w.route("/", insightRoutes(deps));
  w.route("/", summaryRoutes(deps));
  w.route("/", alertRoutes(deps));
  w.route("/", setupRoutes(deps));
  w.route("/", checklistRoutes(deps));
  w.route("/", taggerRoutes(deps));
  w.route("/", profileRoutes(deps));
  w.route("/", peopleRoutes(deps));
  w.route("/", sourceRoutes(deps));
  w.route("/", importRoutes(deps));
  w.route("/", offlineRoutes(deps));
  w.route("/", adCostRoutes(deps));
  w.route("/", attentionRoutes(deps));
  w.route("/", moneyRoutes(deps));
  w.route("/", privacyRoutes(deps));
  w.route("/", warehouseRoutes(deps));
  w.route("/", audienceRoutes(deps));
  w.route("/", shareRoutes(deps));
  w.route("/", linkRoutes(deps));
  w.route("/", landingRoutes(deps));
  w.route("/", leadRoutes(deps));
  w.route("/", pageTestRoutes(deps));
  w.route("/", goalRoutes(deps));
  api.route("/w/:ws", w);
  return api;
}
