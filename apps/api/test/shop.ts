import { createHash } from "node:crypto";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { evaluateAudiences, routeBatch, syncAudiences, VersionCache } from "@olanva/worker";
import { expect } from "vitest";
import type { harness } from "./harness.js";

// A shop with audiences and the destinations they sync to, for the audience and engagement tests.
export const DAY = 86_400_000;
export const sha = (v: string) => createHash("sha256").update(v).digest("hex");
export const consent = (...purposes: string[]) => ({ consent: { purposes, signals: { answered: true } } });
export const ads = consent("analytics", "marketing");
export const ago = (now: number, days: number) => new Date(now - days * DAY).toISOString();

// Bought twice or more in 90 days, not in the last 30 (prd/journeys.md).
export const lapsed = {
  all: [{ event: "Order Completed", days: 90, count: { atLeast: 2 } }, { not: { event: "Order Completed", days: 30 } }],
};

// A shop with the destinations and audiences given, and a clock the test moves.
export async function shop(
  h: Awaited<ReturnType<typeof harness>>,
  config: { destinations: object; audiences?: object; traitQueries?: object; rollups?: object },
  connections: Record<string, { module: string; secrets: object }>,
  vendorFetch?: typeof fetch,
) {
  const w = await h.workspace({ mia: { role: "owner" }, pia: { role: "privacy" } });
  const mia = w.users.mia!;
  for (const [name, c] of Object.entries(connections))
    expect((await mia.put(`${w.path}/connections/${name}`, c)).status).toBe(200);
  const publish = async (extra: object = {}) => {
    const draft = await mia.put(`${w.path}/draft`, { config: { v: 1, ...config, ...extra } });
    expect(draft.status).toBe(200);
    return mia.post(`${w.path}/publish`);
  };
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const versions = new VersionCache(h.t.db);
  const clock = { now: Date.now() };
  const deps = async () => {
    await versions.refresh();
    return {
      db: h.t.db,
      versions,
      catalogue,
      now: () => new Date(clock.now),
      secretKey: h.secretKey,
      ...(vendorFetch && { fetch: vendorFetch }),
    };
  };
  const ingest = createIngest(h.t.db);
  const collect = async (batch: object[]) => {
    const r = await ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: web.writeKey, batch }),
    });
    expect(r.status).toBe(200);
    const d = await deps();
    while ((await routeBatch(d)) > 0);
  };
  // A signed-in shopper, their email if any, the consent they gave, and orders days ago.
  const shopper = (name: string, email: string | null, context: object, orders: number[]) => [
    { type: "identify", messageId: `${name}-id`, userId: `u-${name}`, traits: email ? { email } : {}, context },
    ...orders.map((d, i) => ({
      type: "track",
      event: "Order Completed",
      messageId: `${name}-o${i}`,
      userId: `u-${name}`,
      timestamp: ago(clock.now, d),
      properties: { total: 20 },
      context,
    })),
  ];
  const run = async () => {
    await evaluateAudiences(await deps());
    await syncAudiences(await deps());
  };
  const audiences = async () => (await mia.get(`${w.path}/audiences`)).body.audiences;
  return { ...w, mia, publish, collect, shopper, run, audiences, clock, deps };
}
