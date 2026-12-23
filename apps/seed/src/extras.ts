// What a workspace can be given on top of its traffic.
import { randomUUID } from "node:crypto";
import { adCosts, asSystem, sources } from "@olanva/db";
import { and, eq, sql } from "drizzle-orm";
import { chance, rand } from "./random.ts";
import { buyers, call, clock, currency, DAY, days, db, kind, realNow, ws } from "./stage.ts";

// What the shop's ads would have cost: Google's campaigns, which its visitors' links name, and one
// of Meta's that no link does. Held by a source that reads nothing, so no platform is asked.
export async function seedSpend() {
  const ads = [
    { platform: "linkedin", id: "4417", campaign: "Ops leaders", channel: "Paid social", perDay: 58 },
    { platform: "meta", id: "2207", campaign: "Learn to swim", channel: "Paid social", perDay: 11 },
    { platform: "google", id: "30811", campaign: "Swimming lessons", channel: "Paid search", perDay: 14 },
    { platform: "meta", id: "1188", campaign: "Spring greens", channel: "Paid social", perDay: 8 },
    { platform: "google", id: "20417", campaign: "Houseplants", channel: "Paid search", perDay: 9 },
    { platform: "google", id: "20655", campaign: "Workflow software", channel: "Paid search", perDay: 74 },
    { platform: "meta", id: "1202", campaign: "Retargeting, all products", channel: "Paid social", perDay: 12 },
  ].filter((a) => WHOSE[a.campaign]!());
  await asSystem(db, async (tx) => {
    const [had] = await tx
      .select({ id: sources.id })
      .from(sources)
      .where(and(eq(sources.workspaceId, ws), eq(sources.name, "ads")));
    const [src] = had
      ? [had]
      : await tx
          .insert(sources)
          .values({
            workspaceId: ws,
            name: "ads",
            type: "connector",
            module: "csv",
            writeKey: `wk_${randomUUID()}`,
            origins: [],
          })
          .returning({ id: sources.id });
    for (const a of ads)
      await tx
        .insert(adCosts)
        .values(
          Array.from({ length: days }, (_, i) => {
            const spend = Math.round(a.perDay * (0.6 + rand() * 0.8) * 100) / 100;
            return {
              workspaceId: ws,
              sourceId: src!.id,
              day: new Date(realNow - i * DAY).toISOString().slice(0, 10),
              campaignId: a.id,
              campaign: a.campaign,
              platform: a.platform,
              channel: a.channel,
              spend,
              currency,
              clicks: Math.round(spend / (a.perDay > 50 ? 6 : 0.8)),
              impressions: Math.round(spend * 40),
            };
          }),
        )
        .onConflictDoNothing();
  });
  await seedAds();
}

const [sells, swims] = [() => kind !== "shop" && buyers !== "people", () => kind !== "shop" && buyers === "people"];
const WHOSE: Record<string, () => boolean> = {
  "Ops leaders": sells,
  "Workflow software": sells,
  "Learn to swim": swims,
  "Swimming lessons": swims,
  Houseplants: () => kind !== "leads",
  "Spring greens": () => kind !== "leads",
  "Retargeting, all products": () => kind !== "leads",
};

// What each ad in those campaigns cost, by the names their links carry (facts.ts). Some of the first
// one's cost is no ad's.
const ADS: Record<string, [group: string, ad: string, part: number][]> = {
  Houseplants: [
    ["Indoor plants", "carousel-monstera", 0.45],
    ["Indoor plants", "video-repotting", 0.3],
    ["Beginners", "offer-10-off", 0.2],
  ],
  "Spring greens": [
    ["Plant owners", "shelf-makeover", 0.4],
    ["Plant owners", "before-and-after", 0.35],
    ["New homes", "first-plant", 0.25],
  ],
  "Workflow software": [
    ["Approvals", "demo-short", 0.5],
    ["Approvals", "checklist", 0.3],
    ["Audit", "customer-story", 0.2],
  ],
  "Learn to swim": [
    ["Adults", "never-too-late", 0.6],
    ["Parents", "small-classes", 0.4],
  ],
  "Swimming lessons": [
    ["Adults", "first-lesson-free", 0.7],
    ["Children", "saturday-lanes", 0.3],
  ],
};
export async function seedAds() {
  await asSystem(db, async (tx) => {
    for (const [campaign, ads] of Object.entries(ADS))
      for (const [i, [group, ad, part]] of ads.entries())
        await tx.execute(
          sql`insert into ad_splits (workspace_id, source_id, day, platform, campaign_id, group_id, "group", ad_id, ad, spend, currency, clicks, impressions)
            select workspace_id, source_id, day, platform, campaign_id, ${group}, ${group}, campaign_id || ${`-${i}`}, ${ad}, round((spend * ${part}::float8)::numeric, 2)::float8, currency, round(clicks * ${part}::float8), round(impressions * ${part}::float8)
            from ad_costs where workspace_id = ${ws} and campaign = ${campaign} on conflict do nothing`,
        );
  });
}

// Store and phone sales from a till's file, by people the site knows and a few it doesn't.
export async function seedOffline() {
  // The files arrive now. What is in them happened before.
  clock.at = realNow;
  const known = await asSystem(db, async (tx) => {
    const { rows } = await tx.execute<{ email: string; profile: string; at: string }>(
      sql`select value as email, profile_id as profile, first_seen as at from identifiers where workspace_id = ${ws} and type = 'email' order by md5(value) limit 26`,
    );
    // Some of them first came by an ad, whose click the demo's visits don't carry.
    for (const [n, x] of rows.slice(0, 14).entries())
      await tx.execute(
        sql`insert into profile_click_ids (workspace_id, profile_id, type, value, captured_at) values (${ws}, ${x.profile}, ${n % 3 ? "gclid" : "fbclid"}, ${`demo-${n}`}, ${x.at}) on conflict do nothing`,
      );
    return rows;
  });
  const buyers = [
    ...known.map((k) => ({ email: k.email, from: new Date(k.at).getTime() })),
    ...Array.from({ length: 9 }, (_, i) => ({ email: `walk-in-${i + 1}@example.com`, from: realNow - 40 * DAY })),
  ];
  for (const place of ["store", "phone"] as const) {
    const lines = ["Receipt,Email,Date,Amount"];
    for (const [i, x] of buyers.entries()) {
      if ((i % 3 === 0) !== (place === "phone")) continue;
      const sold = x.from + rand() * Math.max(DAY, realNow - x.from - DAY);
      lines.push(
        `${place}-${1000 + i},${x.email},${new Date(Math.min(sold, realNow - 3_600_000)).toISOString()},${(18 + rand() * 140).toFixed(2)}`,
      );
    }
    const spec = {
      type: "track",
      event: "Order Completed",
      offline: place,
      currency: "USD",
      columns: { Receipt: "id", Email: "email", Date: "timestamp", Amount: "amount" },
      basis: { kind: "consent_elsewhere", purposes: ["analytics", "marketing"] },
    };
    await call("POST", "/imports", {
      csv: lines.join("\n"),
      file: place === "store" ? "till-export.csv" : "phone-orders.csv",
      spec,
      confirmed: true,
    });
  }
}

// Money given back on some of the last weeks' orders, a few of them in full.
export async function seedRefunds() {
  clock.at = realNow;
  const { rows } = await asSystem(db, (tx) =>
    tx.execute<{ id: string; total: number; at: string }>(
      sql`select distinct on (order_id) order_id as id, (body->'properties'->>'value')::float8 as total, received_at as at from events where workspace_id = ${ws} and name = 'Order Completed' and order_id is not null and body->'properties'->>'value' is not null and received_at > ${new Date(realNow - 40 * DAY).toISOString()} order by order_id, id`,
    ),
  );
  const lines = ["Refund,Order,Date,Amount,Currency"];
  for (const o of rows.filter((_, i) => i % 14 === 0)) {
    const back = new Date(
      Math.min(new Date(o.at).getTime() + (2 + rand() * 9) * DAY, realNow - 3_600_000),
    ).toISOString();
    lines.push(`R-${o.id},${o.id},${back},${(chance(0.6) ? o.total : o.total / 2).toFixed(2)},USD`);
  }
  const spec = {
    source: "returns",
    type: "track",
    event: "Order Refunded",
    columns: { Refund: "id", Order: "property.order_id", Date: "timestamp", Amount: "amount", Currency: "currency" },
    basis: { kind: "contract", purposes: ["analytics"] },
  };
  await call("POST", "/imports", { csv: lines.join("\n"), file: "returns.csv", spec, confirmed: true });
}
