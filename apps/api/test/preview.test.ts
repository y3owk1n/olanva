import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, seedSource, type FakeVendor } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
beforeAll(async () => {
  h = await harness();
  vendor = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

test("B126 preview shows each changed destination's payloads under the published config and the draft, and B136 their issues, with nothing sent", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const ph = { module: "posthog", settings: { host: new URL(vendor.url).origin, apiKey: "phc_test" } };
  await mia.put(`${path}/draft`, { config: { v: 1, destinations: { ph } } });
  await mia.post(`${path}/publish`);
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [
        {
          type: "track",
          event: "Order Completed",
          messageId: "pv1",
          anonymousId: "a1",
          timestamp: "2026-12-01T10:00:00.000Z",
        },
        { type: "track", event: "Order Completed", messageId: "pv2", userId: "é".repeat(150) },
      ],
    }),
  });
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  await routeBatch({ db: h.t.db, versions, catalogue, now: () => new Date() });

  // The draft renames the event. A user id over 200 bytes (150 two-byte letters) is a PostHog validate issue.
  await mia.put(`${path}/draft`, {
    config: { v: 1, destinations: { ph: { ...ph, events: { "Order Completed": { as: "purchase" } } } } },
  });
  const r = await mia.get(`${path}/preview`);
  expect(r.status).toBe(200);
  const [d] = r.body.destinations;
  expect(d).toMatchObject({ name: "ph", module: "posthog", issues: 1 });
  const [long, plain] = d.events;
  expect(plain.published.payload).toMatchObject({ event: "Order Completed", distinct_id: "a1" });
  expect(plain.draft.payload).toMatchObject({ event: "purchase", distinct_id: "a1" });
  expect(long.draft.issues).toEqual([{ field: "distinct_id", message: "a distinct id of 1 to 200 bytes" }]);
  expect(vendor.requests).toHaveLength(0);
});
