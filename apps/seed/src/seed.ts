// Fills a workspace with weeks of a small shop's traffic, so every console screen has something
// to show. It runs the real collector, API and worker in this process on a clock it moves day
// by day, so history lands where it would have. For development only. Stop pnpm dev first, or
// its worker takes the events and stamps them today.
//
//   node apps/seed/src/seed.ts --workspace <id> [--days 60] [--add leads|spend|ads|offline|refunds]
//
// --add leads gives a workspace that already has its traffic a leads side: visitors from companies,
// and a CRM that closes deals. Its config and draft stay as they are.
// --add refunds gives money back on some of its orders.
// --add offline gives it store and phone sales, most by people who came to the site first.
// --add spend gives it what its Google and Meta ads would have cost, and nothing else.
// --add ads splits what they already cost by ad.
//
// Reads dev.env's settings from the environment. Sends nothing to a real vendor: the webhook
// goes to OLANVA_SEED_WEBHOOK (the demo shop's /hook by default, shop/server.ts) and the warehouse is a
// local database.
import type { Config } from "@olanva/config";
import { makeBuyers } from "./buyers.ts";
import { addFacts } from "./facts.ts";
import { seedAds, seedOffline, seedRefunds, seedSpend } from "./extras.ts";
import { laterPlan, leadsPlan, shopPlan } from "./plans.ts";
import { makeShoppers } from "./shoppers.ts";
import {
  add,
  adding,
  b2b,
  call,
  clock,
  close,
  countPeople,
  DAY,
  days,
  online,
  publicUrl,
  publish,
  realNow,
  start,
  warehouseUrl,
  work,
  ws,
} from "./stage.ts";

const alone: Record<string, { run: () => Promise<void>; said: string }> = {
  spend: { run: seedSpend, said: `${days} days of ad costs` },
  ads: { run: seedAds, said: "costs by ad" },
  offline: { run: seedOffline, said: "offline sales" },
  refunds: { run: seedRefunds, said: "refunds" },
};

try {
  const only = alone[add ?? ""];
  if (only) await only.run();
  const said = only ? only.said : await fill();
  process.stdout.write(`seeded ${said}.\n`);
} finally {
  await close();
}

// Its sources and plan, then every day's visitors in the order they came.
async function fill(): Promise<string> {
  // Sources: the site the demo shop is, and the shop's backend.
  const { sources: existing } = await call<{ sources: { name: string; type: string; writeKey: string }[] }>(
    "GET",
    "/sources",
  );
  // The demo shop on :8070, by name and by the host the console is opened at.
  const origins = [...new Set(["http://localhost:8070", `http://${new URL(publicUrl).hostname}:8070`])];
  const web =
    existing.find((s) => s.type === "browser") ??
    (await call<{ source: { writeKey: string } }>("POST", "/sources", { name: "web", type: "browser", origins }))
      .source;
  const { source: backend } = await call<{ source: { writeKey: string; secret: string } }>("POST", "/sources", {
    name: online ? "backend" : "crm",
    type: "server",
  });
  if (!adding) await call("PUT", "/connections/warehouse", { module: "postgres", secrets: { url: warehouseUrl } });

  if (online) await publish(shopPlan, "The shop's first plan, its webhook and warehouse, and five audiences");
  else if (!adding) await publish(leadsPlan, "The first plan, a webhook, and two audiences");
  // The warehouse loads from the hour it is first seen (B106).
  await work();

  const shoppers = [...(online ? makeShoppers(days) : []), ...(b2b ? makeBuyers(days) : [])];
  const actions = shoppers.flatMap((s) => s.actions).sort((a, b) => a.at - b.at);
  const site = { origin: "http://localhost:8070", "sec-fetch-site": "same-origin" };
  let day = start;
  let later = false;
  for (const a of actions) {
    while (a.at >= day + DAY) {
      clock.at = day + DAY - 1;
      await work();
      day += DAY;
      if (online && !later && day >= start + Math.floor(days / 2) * DAY) {
        later = true;
        clock.at = day + 9 * 3_600_000;
        await publish(laterPlan, "Spenders and VIPs, with lifetime value from the warehouse");
      }
    }
    clock.at = a.at;
    await a.run({ site, web: web.writeKey, backend });
  }
  clock.at = realNow;
  await work();
  await countPeople();

  if (!adding) {
    // Left as a draft for you to review: Meta, with a token that is not real.
    await call("PUT", "/connections/meta", { module: "meta", secrets: { accessToken: "EAAB-seed-token-not-real" } });
    const d = await call<{ revision: number; config: Config }>("GET", "/draft");
    d.config.destinations["meta"] = {
      module: "meta",
      connection: "meta",
      settings: { pixelId: "1234567890" },
      purposes: ["marketing"],
      enabled: true,
    };
    await call("PUT", "/draft", { config: d.config, revision: d.revision });
    await seedSpend();
  }
  await addFacts(process.env["DATABASE_URL"]!, ws);
  return `${shoppers.length} people over ${days} days, ${actions.length} calls to the collector${adding ? "" : ". Meta waits in the draft"}`;
}
