import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@olanva/destinations";
import { createIngest } from "@olanva/ingest";
import { fakeVendor, seedSource, via, type FakeVendor } from "@olanva/testkit";
import { deliverDue, routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let now = new Date();
let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
beforeAll(async () => {
  vendor = await fakeVendor();
  h = await harness(() => now, via(vendor));
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

test("B130 an ad destination shows the share of conversions with a click id, an email and its cookie, and warns when one halves", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  await mia.put(`${path}/connections/meta-main`, { module: "meta", secrets: { accessToken: "EAAB".padEnd(30, "x") } });
  await mia.put(`${path}/draft`, {
    config: {
      v: 1,
      destinations: {
        meta: { module: "meta", settings: { pixelId: "1234567890" }, connection: "meta-main", purposes: ["necessary"] },
      },
    },
  });
  expect((await mia.post(`${path}/publish`)).status).toBe(200);
  const api = await seedSource(h.t.db, "server", [], ws, "api");
  const ingest = createIngest(h.t.db);
  const versions = new VersionCache(h.t.db);
  const deps = { db: h.t.db, versions, catalogue, now: () => now, secretKey: h.secretKey, fetch: via(vendor) };
  const send = async (at: Date, events: { click: boolean; cookie: boolean }[]) => {
    now = at;
    const batch = events.map((e, i) => ({
      type: "track",
      event: "Order Completed",
      messageId: `${at.getTime()}-${i}`,
      userId: `u${i}`,
      timestamp: at.toISOString(),
      traits: { email: `p${i}@shop.example` },
      properties: { revenue: 10, currency: "USD" },
      context: {
        ip: "203.0.113.9",
        ...(e.click && { clickIds: { fbclid: "IwAR" }, clickSeen: { fbclid: at.getTime() } }),
        ...(e.cookie && { cookies: { _fbp: "fb.1.1.2" } }),
      },
    }));
    await ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
      body: JSON.stringify({ batch }),
    });
    await versions.refresh();
    await routeBatch(deps);
    await deliverDue(deps);
  };
  const today = new Date();
  const all = { click: true, cookie: true };
  await send(new Date(today.getTime() - 10 * 86_400_000), [all, all, all, all]);
  await send(new Date(today.getTime() - 3_600_000), [
    all,
    { click: false, cookie: true },
    { click: false, cookie: true },
    { click: false, cookie: true },
  ]);
  now = today;

  const r = await mia.get(`${path}/health`);
  expect(r.body.match.meta).toEqual({
    week: { conversions: 4, clickId: 0.25, email: 1, cookie: 1 },
    before: { conversions: 4, clickId: 1, email: 1, cookie: 1 },
    warnings: ["Conversions carrying a click id fell from 100% to 25% against the week before."],
  });
});
