import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { fakeVendor, seedSource, type FakeVendor } from "@fluxwren/testkit";
import { checkAlerts, deliverDue, routeBatch, VersionCache } from "@fluxwren/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
let slack: FakeVendor;
beforeAll(async () => {
  h = await harness();
  vendor = await fakeVendor();
  slack = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await slack.close();
  await h.close();
});

test("B131 dead deliveries or an event's volume crossing a threshold raise an alert, posted once to Slack and email", async () => {
  const { ws, path, users } = await h.workspace({ mia: { role: "marketer" } });
  const mia = users.mia!;
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], ws, "web");
  await mia.put(`${path}/draft`, { config: { v: 1, destinations: { hook: { module: "webhook", settings: { url: vendor.url } } } } });
  await mia.post(`${path}/publish`);
  // Slack must be https, so the fake vendor is reached through a fetch that rewrites the host.
  const slackUrl = "https://hooks.slack.test/services/T000/B000/XXXXXXXXsecret";
  const fetchVia: typeof fetch = (url, init) => fetch(String(url) === slackUrl ? slack.url : url, init);
  const mails: { to: string[]; subject: string; text: string }[] = [];
  const deps = { db: h.t.db, now: () => new Date(), secretKey: h.secretKey, fetch: fetchVia, mail: async (to: string[], subject: string, text: string) => void mails.push({ to, subject, text }) };

  const dead = await mia.post(`${path}/alert-rules`, { name: "Hook failing", kind: "dead", destination: "hook", window: "1h", threshold: 0, emails: ["ops@shop.example"], slackWebhook: slackUrl });
  expect(dead.status).toBe(201);
  expect(dead.text).not.toContain("secret");
  await mia.post(`${path}/alert-rules`, { name: "No orders", kind: "volume", event: "Order Completed", window: "1h", threshold: 1, direction: "below" });

  await checkAlerts(deps);
  let listed = (await mia.get(`${path}/alerts`)).body;
  expect(listed.alerts.map((a: any) => a.message)).toEqual(["No orders: 0 Order Completed events in the last 1h, below the threshold of 1"]);

  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const route = { db: h.t.db, versions, catalogue, now: () => new Date(), secretKey: h.secretKey };
  await createIngest(h.t.db).request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({ writeKey: web.writeKey, batch: [{ type: "track", event: "Order Completed", messageId: "o1", anonymousId: "a1" }] }),
  });
  await routeBatch(route);
  vendor.respond({ status: 400 });
  await deliverDue(route);

  await checkAlerts(deps);
  await checkAlerts(deps);
  listed = (await mia.get(`${path}/alerts`)).body;
  const byName = Object.fromEntries(listed.alerts.map((a: any) => [a.message.split(":")[0], a]));
  expect(byName["No orders"].closedAt).not.toBeNull();
  expect(byName["Hook failing"]).toMatchObject({ closedAt: null, value: 1, notified: { slack: "sent", email: "sent" } });
  expect(slack.requests.map((r) => r.body.text)).toEqual(["Fluxwren alert. Hook failing: 1 dead deliveries to hook in the last 1h, above the threshold of 0"]);
  expect(mails).toEqual([{ to: ["ops@shop.example"], subject: "Fluxwren alert: Hook failing", text: expect.stringContaining("1 dead deliveries") }]);
  expect(JSON.stringify(listed)).not.toContain("XXXXXXXXsecret");
  expect(listed.rules.find((r: any) => r.name === "Hook failing").slackHint).toBe("cret");
});
