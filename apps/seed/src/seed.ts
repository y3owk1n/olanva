// Fills a workspace with weeks of a small shop's traffic, so every console screen has something
// to show. It runs the real collector, API and worker in this process on a clock it moves day
// by day, so history lands where it would have. For development only. Stop pnpm dev first, or
// its worker takes the events and stamps them today.
//
//   node apps/seed/src/seed.ts --workspace <id> [--days 60 | --empty] [--add leads|spend|ads|offline|refunds|recent|more|features]
//
// --add leads gives a workspace that already has its traffic a leads side: visitors from companies,
// and a CRM that closes deals. Its config and draft stay as they are.
// --add refunds gives money back on some of its orders.
// --add offline gives it store and phone sales, most by people who came to the site first.
// --add recent goes on from the last day filled until yesterday.
// --add more gives a shop that many days again of other shoppers, once.
// --add features gives it links, a page test, alerts, goals and a client's link, where it has none.
// --add spend gives it what its Google and Meta ads would have cost, and nothing else.
// --add ads splits what they already cost by ad.
//
// Reads dev.env's settings from the environment. Sends nothing to a real vendor: the webhook
// goes to OLANVA_SEED_WEBHOOK (the demo shop's /hook by default, shop/server.ts) and the warehouse is a
// local database.
import type { Config } from "@olanva/config";
import { addFacts } from "./facts.ts";
import { addFeatures, addFeaturesLater } from "./features.ts";
import { makeLeads, TO_COMPANIES, TO_PEOPLE } from "./leads.ts";
import { seedAds, seedOffline, seedRefunds, seedSpend } from "./extras.ts";
import { laterPlan, leadsPlan, shopPlan } from "./plans.ts";
import { makeShoppers } from "./shoppers.ts";
import {
  add,
  adding,
  backendOf,
  buyers,
  call,
  clock,
  close,
  countPeople,
  DAY,
  days,
  empty,
  kind,
  leads,
  liveFromTheStart,
  online,
  publicUrl,
  publish,
  realNow,
  site,
  start,
  versionsBefore,
  warehouseUrl,
  work,
  ws,
} from "./stage.ts";

const alone: Record<string, { run: () => Promise<void>; said: string }> = {
  spend: { run: seedSpend, said: `${days} days of ad costs` },
  ads: { run: seedAds, said: "costs by ad" },
  offline: { run: seedOffline, said: "offline sales" },
  refunds: { run: seedRefunds, said: "refunds" },
  features: { run: addFeaturesLater, said: "what a marketer makes by hand" },
};
// The tools that work on the site itself, for each kind of business.
const ON_SITE: [module: string, settings: object][] =
  kind !== "leads"
    ? [
        ["how-heard", {}],
        ["whatsapp", { event: "WhatsApp Opened" }],
      ]
    : [
        ["how-heard", { after: "Lead Created" }],
        ["whatsapp", { event: "WhatsApp Opened" }],
        ...(buyers === "people" ? [["consent-banner", { colour: "#07405a" }] as [string, object]] : []),
      ];

try {
  const only = alone[add ?? ""];
  if (only) await only.run();
  const said = only ? only.said : await fill();
  process.stdout.write(empty ? "set up, with nobody in it yet.\n" : `seeded ${said}.\n`);
} finally {
  await close();
}

// Its sources and plan, then every day's visitors in the order they came.
async function fill(): Promise<string> {
  if (days < 1) return "nothing, as it is up to date";
  const web = await setUp();
  if (empty) return "";
  if (!adding && versionsBefore) await liveFromTheStart();
  const backend = await backendOf(kind !== "leads" && add !== "leads" ? "backend" : "crm");
  // The warehouse loads from the hour it is first seen (B106).
  await work();

  const people = [
    ...(online ? makeShoppers(days) : []),
    ...(leads ? makeLeads(days, buyers === "people" && add !== "leads" ? TO_PEOPLE : TO_COMPANIES) : []),
  ];
  const actions = people.flatMap((s) => s.actions).sort((a, b) => a.at - b.at);
  const from = { origin: site, "sec-fetch-site": "same-origin" };
  let day = start;
  let later = false;
  for (const a of actions) {
    while (a.at >= day + DAY) {
      clock.at = day + DAY - 1;
      await work();
      day += DAY;
      if (online && !adding && versionsBefore < 2 && !later && day >= start + Math.floor(days / 2) * DAY) {
        later = true;
        clock.at = day + 9 * 3_600_000;
        await publish(laterPlan, "Spenders and VIPs, with lifetime value from the warehouse");
      }
    }
    clock.at = a.at;
    await a.run({ site: from, web: web.writeKey, backend });
  }
  clock.at = realNow;
  await work();
  await countPeople();

  if (!adding && online) {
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
  }
  if (!adding || add === "recent" || add === "more") await seedSpend();
  if (!adding && online) {
    await seedOffline();
    await seedRefunds();
    await work();
  }
  if (!adding) await addFeatures({ site: from, web: web.writeKey, backend });
  await addFacts(
    process.env["DATABASE_URL"]!,
    ws,
    kind === "leads" ? (buyers === "people" ? "school" : "company") : "shop",
  );
  return `${people.length} people over ${days} days, ${actions.length} calls to the collector`;
}

// Its website, the tools that work on it, and its first plan. What is there already stays as it is.
async function setUp(): Promise<{ writeKey: string }> {
  const { sources: had } = await call<{ sources: { name: string; type: string; writeKey: string }[] }>(
    "GET",
    "/sources",
  );
  // The demo sites, by name and by the host the console is opened at.
  const origins = [...new Set([site, "http://localhost:8070", `http://${new URL(publicUrl).hostname}:8070`])];
  const web =
    had.find((s) => s.type === "browser") ??
    (await call<{ source: { writeKey: string } }>("POST", "/sources", { name: "web", type: "browser", origins }))
      .source;
  if (adding || versionsBefore) return web;
  await call("PUT", "/connections/warehouse", { module: "postgres", secrets: { url: warehouseUrl } });
  for (const [module, settings] of ON_SITE)
    await call("POST", "/sources", { name: module, type: "connector", module, settings });
  if (online) await publish(shopPlan, "The shop's first plan, its webhook and warehouse, and five audiences");
  else await publish(leadsPlan, "The first plan, a webhook, and two audiences");
  return web;
}
