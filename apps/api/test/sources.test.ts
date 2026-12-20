import { createHmac } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { checkAlerts, routeBatch, VersionCache } from "@fluxwren/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
});
afterAll(async () => {
  await h.close();
});

async function route() {
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  while ((await routeBatch({ db: h.t.db, versions, catalogue, now: () => clock })) > 0);
}

// A shop with a form tool that signs its webhooks like Typeform: "sha256=" and base64.
async function forms() {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  expect((await mia.put(`${w.path}/connections/typeform`, { module: "signed-webhook", secrets: { signingSecret: "whsec-forms" } })).status).toBe(200);
  const settings = { header: "typeform-signature", prefix: "sha256=", encoding: "base64", event: "Form Submitted", id: "event_id", email: "form_response.answers.email", properties: "form_response" };
  const made = await mia.post(`${w.path}/sources`, { name: "forms", type: "connector", module: "signed-webhook", connection: "typeform", settings });
  expect(made.status).toBe(201);
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  const send = (body: string, signature?: string) =>
    ingest.request(`/v1/hooks/${made.body.source.id}`, { method: "POST", headers: { "content-type": "application/json", ...(signature !== undefined && { "typeform-signature": signature }) }, body });
  const sign = (body: string, secret = "whsec-forms") => `sha256=${createHmac("sha256", secret).update(body).digest("base64")}`;
  const health = async () => (await mia.get(`${w.path}/sources/${made.body.source.id}/health`)).body;
  return { ...w, mia, id: made.body.source.id as string, send, sign, health };
}

test("B180 a webhook source takes only what the vendor signed, and records each refusal", async () => {
  const s = await forms();
  const body = JSON.stringify({ event_id: "ev-1", form_response: { form_id: "f1", answers: { email: "ann@shop.example" } } });

  expect((await s.send(body)).status).toBe(401);
  expect((await s.send(body, s.sign(body, "someone-else"))).status).toBe(401);
  expect((await s.send(body.replace("ann", "bob"), s.sign(body))).status).toBe(401);
  expect((await s.send(body, s.sign(body))).status).toBe(200);
  // The vendor retrying the same delivery is the same event.
  expect((await s.send(body, s.sign(body))).status).toBe(200);
  await route();

  const listed = (await s.mia.get(`${s.path}/events?name=${encodeURIComponent("Form Submitted")}`)).body.events;
  expect(listed).toHaveLength(1);
  const detail = (await s.mia.get(`${s.path}/events/${listed[0].eventId}`)).body;
  expect(detail.copies[0].body).toMatchObject({ type: "track", event: "Form Submitted", properties: { form_id: "f1" }, context: { traits: { email: "ann@shop.example" } } });
  expect((await s.mia.get(`${s.path}/profiles?email=ann@shop.example`)).status).toBe(200);

  const { rejections } = await s.health();
  expect(rejections.map((r: any) => [r.reason, r.count, r.sample])).toEqual(
    expect.arrayContaining([
      ["unsigned", 1, null],
      ["bad signature", 2, null],
    ]),
  );
  expect(rejections).toHaveLength(2);
});

test("B189 a source shows its last good webhook, what it received and rejected and why, and alerts after a silence", async () => {
  const s = await forms();
  const good = JSON.stringify({ event_id: "ev-2", form_response: { answers: { email: "cy@shop.example" } } });
  const noId = JSON.stringify({ form_response: { answers: {} } });
  await s.send(good, s.sign(good));
  // Signed but unreadable: answered 2xx, since sending it again would not help.
  const r = await s.send(noId, s.sign(noId));
  expect(r.status).toBe(200);
  await s.send(good);

  const health = await s.health();
  expect(health.lastOkAt).toBe(clock.toISOString());
  expect(health.days).toEqual([{ day: clock.toISOString().slice(0, 10), received: 3, rejected: 2 }]);
  expect(health.rejections.find((x: any) => x.reason === "no id at event_id")).toMatchObject({ count: 1, sample: noId });

  expect((await s.mia.post(`${s.path}/alert-rules`, { name: "Forms quiet", kind: "silence", source: "forms", window: "6h" })).status).toBe(201);
  const alerting = { db: h.t.db, now: () => clock, secretKey: h.secretKey };
  await checkAlerts(alerting);
  expect((await s.mia.get(`${s.path}/alerts`)).body.alerts).toEqual([]);
  clock = new Date(clock.getTime() + 7 * 3_600_000);
  await checkAlerts(alerting);
  expect((await s.mia.get(`${s.path}/alerts`)).body.alerts.map((a: any) => a.message)).toEqual(["Forms quiet: nothing has come from forms in the last 6h"]);
});
