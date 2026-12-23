// What a marketer makes by hand, so no page of a demo is empty: links, a page test, alerts, goals, notes, a
// saved filter and a client's link. Each through the API, and only where there is none yet.
import { asSystem } from "@olanva/db";
import { workOut } from "@olanva/insights";
import { sql } from "drizzle-orm";
import { answerConsent, fromBrowser, type Ctx } from "./collector.ts";
import { chance, rand } from "./random.ts";
import { buyers, call, clock, DAY, db, kind, lookForAlerts, margin, realNow, site, ws, work } from "./stage.ts";

const [shop, school] = [kind !== "leads", kind === "leads" && buyers === "people"];
const dayOf = (ago: number) => new Date(realNow - ago * DAY).toISOString().slice(0, 10);

export async function addFeatures(as: Ctx): Promise<void> {
  await links();
  if (shop) await pageTest(as);
  await numbers();
  await alerts();
}

// Short links for a poster and a leaflet, and the days people opened them.
async function links() {
  const { links: had } = await call<{ links: unknown[] }>("GET", "/short-links");
  if (had.length) return;
  const list: [name: string, path: string, busy: number][] = shop
    ? [
        ["Packing slip", "/?utm_source=packing-slip&utm_medium=print&utm_campaign=second-order", 5],
        ["Instagram bio", "/?utm_source=instagram&utm_medium=social&utm_campaign=bio", 14],
      ]
    : school
      ? [["Library leaflet", "/school?utm_source=leaflet&utm_medium=qr&utm_campaign=library-leaflet", 6]]
      : [["Webinar slides", "/company?utm_source=webinar&utm_medium=email&utm_campaign=audit-ready", 9]];
  for (const [name, path, busy] of list) {
    const { id } = await call<{ id: string }>("POST", "/short-links", { name, to: `${site}${path}` });
    await opened(id, busy, 40);
  }
}
async function opened(id: string, busy: number, days: number) {
  const rows = Array.from(
    { length: days },
    (_, ago) => sql`(${ws}, ${id}, ${dayOf(ago)}, ${1 + Math.floor(rand() * busy)})`,
  );
  await asSystem(db, (tx) =>
    tx.execute(sql`insert into short_link_days (workspace_id, link_id, day, clicks) values ${sql.join(rows, sql`, `)}`),
  );
}

// B335: two versions of the spring page, behind the code on a poster in the shop's window. Most who scan it only
// look, and more of those shown the second page buy.
const SCANNED = 170;
const BUY = { a: 0.08, b: 0.25 };
async function pageTest(shopAs: Ctx) {
  const { tests } = await call<{ tests: unknown[] }>("GET", "/page-tests");
  if (tests.length) return;
  const from = 34;
  clock.at = realNow - (from + 1) * DAY;
  const tags = "utm_source=poster&utm_medium=qr&utm_campaign=spring-window";
  const pages = { a: `${site}/spring?${tags}`, b: `${site}/spring-b?${tags}` };
  const { url } = await call<{ url: string }>("POST", "/page-tests", {
    name: "Spring window poster",
    ...pages,
    side: "shop",
  });
  const code = url.split("/").at(-1)!;
  const visits: { at: number; run: () => Promise<void> }[] = [];
  for (const arm of ["a", "b"] as const)
    for (let i = 0; i < SCANNED; i++)
      visits.push({
        at: realNow - rand() * from * DAY,
        run: async () => {
          const browser = await answerConsent(shopAs, ["analytics", "marketing"]);
          const context = {
            consent: browser.consent,
            campaign: { source: "poster", medium: "qr", name: "spring-window" },
            page: { url: `${pages[arm]}&ol_test=${code}.${arm}` },
          };
          const does = (event: object) =>
            fromBrowser(shopAs, browser, { ...event, anonymousId: browser.anonymousId, context });
          await does({ type: "page", name: "Spring", properties: { title: "Spring", path: `/spring` } });
          if (chance(BUY[arm]))
            await does({
              type: "track",
              event: "Order Completed",
              properties: {
                order_id: `FH-S${arm}${i}`,
                value: 36,
                currency: "USD",
                category: "pots",
                products: [{ product_id: "terracotta-set", price: 36, quantity: 1 }],
              },
            });
        },
      });
  for (const v of visits.sort((x, y) => x.at - y.at)) {
    clock.at = v.at;
    await v.run();
  }
  clock.at = realNow;
  await work();
  const [link] = (
    await asSystem(db, (tx) => tx.execute<{ id: string }>(sql`select id from short_links where code = ${code}`))
  ).rows;
  await opened(link!.id, 18, from);
}

// What it aims for each month, what happened when, a view worth keeping, and a client's own link.
async function numbers() {
  const { goals } = await call<{ goals: unknown[] }>("GET", "/goals");
  if (!goals.length)
    await call("PUT", "/goals", {
      tz: "UTC",
      goals: shop
        ? { sales: 12_000, orders: 200, order_cost: 35 }
        : school
          ? { leads: 45, won: 4_000, lead_cost: 30 }
          : { leads: 30, won: 150_000, lead_cost: 150 },
    });
  const { notes } = await call<{ notes: unknown[] }>("GET", "/notes");
  if (!notes.length)
    for (const [ago, text] of shop
      ? ([
          [34, "Poster went up in the window"],
          [12, "Free delivery weekend"],
        ] as const)
      : school
        ? ([
            [40, "Leaflets at the library"],
            [15, "Autumn term opened"],
          ] as const)
        : ([
            [27, "Webinar, 140 people"],
            [10, "New pricing page"],
          ] as const))
      await call("POST", "/notes", { day: dayOf(ago), text });
  const { filters } = await call<{ filters: unknown[] }>("GET", "/filters");
  if (!filters.length)
    await call("POST", "/filters", {
      name: "Paid search, on a phone",
      only: { channel: "Paid search", device: "phone" },
    });
  const { shares } = await call<{ shares: unknown[] }>("GET", "/shares");
  if (!shares.length) await call("POST", "/shares", { name: "For the owner", spend: true });
  if (shop && margin === null) await call("PUT", "/settings", { margin: 45 });
}

async function alerts() {
  const { rules } = await call<{ rules: unknown[] }>("GET", "/alerts");
  if (rules.length) return;
  await call("POST", "/alert-rules", { name: "Ads that bring nothing", kind: "waste", threshold: 50 });
  await call("POST", "/alert-rules", { name: "A quiet day", kind: "drop", threshold: 40 });
  await call("POST", "/alert-rules", { name: "A goal at risk", kind: "goal" });
  await call("POST", "/alert-rules", {
    name: "A tool that stops taking events",
    kind: "dead",
    destination: "*",
    threshold: 5,
  });
  await lookForAlerts();
}

// For a workspace that has its traffic already.
export async function addFeaturesLater(): Promise<void> {
  clock.at = realNow;
  const { sources } = await call<{ sources: { type: string; writeKey: string }[] }>("GET", "/sources");
  const web = sources.find((s) => s.type === "browser");
  if (!web) throw new Error("this workspace has no website");
  await addFeatures({
    site: { origin: site, "sec-fetch-site": "same-origin" },
    web: web.writeKey,
    backend: { writeKey: "", secret: "" },
  });
  await workOut(db, ws);
}
