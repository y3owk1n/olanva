import { eq, sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { catalogue } from "@olanva/catalogue";
import { asSystem, ingestQueue, inWorkspace } from "@olanva/db";
import { workOut } from "@olanva/insights";
import { freshDatabase, seedConfig, seedSource } from "@olanva/testkit";
import { routeBatch, VersionCache } from "../src/index.js";
import { START, stream } from "./stream.js";

// Everything routing left behind, with people named by what is theirs rather than by a random id.
async function outcome(events: ReturnType<typeof stream>, plan: object, limit: number) {
  const t = await freshDatabase();
  try {
    const { workspaceId: ws, sourceId } = await seedSource(t.db, "browser", ["https://shop.example"], undefined, "web");
    const config = {
      v: 1,
      plan,
      destinations: {
        hook: { module: "webhook", settings: { url: "https://hook.example" }, purposes: ["marketing"] },
        posthog: {
          module: "posthog",
          settings: { apiKey: "k" },
          purposes: ["analytics"],
          events: { "Order Completed": { path: "both" }, page: {} },
        },
      },
      identity: { limits: { email: 2, anonymous_id: 6 } },
      rollups: { "Order Completed": ["currency"] },
    };
    await seedConfig(t.db, ws, 1, config, new Date(START - 1000));
    for (let i = 0; i < events.length; i += 500)
      await inWorkspace(t.db, ws, (tx) =>
        tx.insert(ingestQueue).values(
          events.slice(i, i + 500).map((e) => ({
            workspaceId: ws,
            sourceId,
            eventId: e.id,
            receivedAt: e.at,
            body: e.body,
            ownOrigin: true,
          })),
        ),
      );
    const versions = new VersionCache(t.db);
    await versions.refresh();
    while ((await routeBatch({ db: t.db, versions, catalogue, now: () => new Date(START + 9e8) }, limit)) > 0);
    // Visits written as events come are the ones all of a person's events make (B247).
    const written = () =>
      asSystem(
        t.db,
        async (tx) =>
          (
            await tx.execute<Record<string, unknown>>(
              sql`select coalesce(p.merged_into::text, v.person) as person, at, until, source, medium, campaign, click, host, content, term, page, exit, pages, device, country from visits v left join profiles p on p.id::text = v.person order by 1, 2, 3`,
            )
          ).rows,
      );
    const asTheyCame = await written();
    await workOut(t.db, ws);
    expect(asTheyCame).toEqual(await written());
    return await asSystem(t.db, async (tx) => {
      const all = async (q: ReturnType<typeof sql>) => (await tx.execute<Record<string, any>>(q)).rows;
      const root = new Map(
        (await all(sql`select id, coalesce(merged_into, id) as root from profiles`)).map((p) => [p["id"], p["root"]]),
      );
      const ids = await all(
        sql`select type, value, profile_id, first_seen, last_seen, event_id from identifiers order by type, value`,
      );
      const named = new Map<string, string>();
      for (const i of ids) named.set(i["profile_id"], `${named.get(i["profile_id"]) ?? ""}${i["type"]}=${i["value"]} `);
      const who = (p: string | null) => (p === null ? null : (named.get(root.get(p)!) ?? "nobody"));
      const with_ = (rows: Record<string, any>[]) =>
        rows
          .map(({ profile_id, ...r }) => ({ who: who(profile_id), ...r }))
          .map((r) => JSON.stringify(r))
          .sort();
      return {
        queue: await tx.$count(ingestQueue, eq(ingestQueue.workspaceId, ws)),
        people: with_(ids),
        events: with_(
          await all(
            sql`select event_id, type, name, order_id, counted, ephemeral, profile_id, body from events where name is distinct from 'Profile Merged'`,
          ),
        ),
        merges: (await all(sql`select count(*)::int n from events where name = 'Profile Merged'`))[0]!["n"],
        traits: with_(await all(sql`select profile_id, name, value, source, at from traits`)),
        consent: with_(await all(sql`select profile_id, purpose, granted, source, at from profile_consent`)),
        clicks: with_(await all(sql`select profile_id, type, value, captured_at from profile_click_ids`)),
        visits: (
          await all(
            sql`select person, at, until, source, medium, campaign, click, host, content, term, page, exit, pages, device, country from visits`,
          )
        )
          .map(({ person, ...v }) => JSON.stringify({ who: named.get(root.get(person) ?? person) ?? person, ...v }))
          .sort(),
        rollups: with_(await all(sql`select profile_id, event, day, dims, currency, count, value_sum from rollups`)),
        refused: (
          await all(
            sql`select a_type, a_value, b_type, b_value, count, reason, first_event_id from refused_links order by 1, 2, 3, 4`,
          )
        ).map((x) => JSON.stringify(x)),
        deliveries: (
          await all(
            sql`select d.event_id, destination, path, status, skip_reason from deliveries d join events e on e.id = d.event_row where e.name is distinct from 'Profile Merged' order by 1, 2, 3, 4, 5`,
          )
        ).map((x) => JSON.stringify(x)),
      };
    });
  } finally {
    await t.drop();
  }
}

test("B294 events routed many at a time leave everyone as one at a time would", async () => {
  // Waiting for a copy is decided one event at a time, so naming its own source sends each that way.
  const alone = Object.fromEntries(
    ["page", "identify", "group", "consent", "Order Completed", "Product Viewed", "Lead Created", "Order Refunded"].map(
      (e) => [e, { routeFrom: "web" }],
    ),
  );
  for (const seed of process.env["SEEDS"]?.split(",").map(Number) ?? [1, 2]) {
    const events = stream(seed, 700);
    // Each has a database of its own.
    const [one, ...many] = await Promise.all([
      outcome(events, alone, 100),
      ...[1000, 37].map(async (limit) => ({ limit, left: await outcome(events, {}, limit) })),
    ]);
    expect(one.queue).toBe(0);
    expect(one.merges).toBeGreaterThan(3);
    expect(one.refused.length).toBeGreaterThan(3);
    for (const { limit, left } of many) expect(left, `seed ${seed}, ${limit} at a time`).toEqual(one);
  }
}, 120_000);
