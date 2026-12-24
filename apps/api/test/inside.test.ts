import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/catalogue";
import { createIngest } from "@olanva/ingest";
import { outgoing } from "@olanva/outgoing";
import { ADMIN_URL, fakeVendor, seedSource, type FakeVendor } from "@olanva/testkit";
import { deliverDue, routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let inside: FakeVendor;
beforeAll(async () => {
  h = await harness(undefined, outgoing());
  inside = await fakeVendor();
});
afterAll(async () => {
  await inside.close();
  await h.close();
});

const SAYS =
  "is inside the server's own network. Nothing is sent there unless OLANVA_PRIVATE_HOSTS on the server names it";

test("B390 a marketer can't use a tool to reach what is beside Olanva, and events go once the server allows it", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  const database = new URL(ADMIN_URL);
  await mia.put(`${path}/connections/lake`, { module: "postgres", secrets: { url: database.href } });
  const config = {
    v: 1,
    destinations: {
      hook: { module: "webhook", settings: { url: inside.url } },
      lake: { module: "postgres", connection: "lake", settings: {} },
    },
  };
  expect((await mia.put(`${path}/draft`, { config })).status).toBe(200);
  expect((await mia.post(`${path}/publish`)).status).toBe(200);
  expect((await mia.post(`${path}/destinations/lake/check`)).body).toEqual({
    ok: false,
    message: `${database.hostname} ${SAYS}`,
  });

  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({
      writeKey: web.writeKey,
      batch: [{ type: "track", event: "Order Completed", messageId: "in-1", anonymousId: "a1" }],
    }),
  });
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  let now = new Date();
  const deps = { db: h.t.db, versions, catalogue, now: () => now, secretKey: h.secretKey };
  await routeBatch(deps);
  await deliverDue({ ...deps, ...outgoing() });
  expect(inside.requests).toEqual([]);
  const tried = (await mia.get(`${path}/events/in-1`)).body.deliveries[0];
  expect(tried).toMatchObject({ status: "retrying", error: { field: "url" } });
  expect(tried.error.message).toContain(SAYS);
  expect(tried.error.fix).toBe("Use an address the internet can reach, or ask whoever runs Olanva to allow this one.");

  now = new Date(now.getTime() + 3_600_000);
  await deliverDue({ ...deps, ...outgoing("127.0.0.0/8") });
  expect(inside.requests).toHaveLength(1);
  expect((await mia.get(`${path}/events/in-1`)).body.deliveries[0].status).toBe("sent");
});
