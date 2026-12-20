import { createHmac } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { fakeVendor, type FakeVendor } from "@fluxwren/testkit";
import { checkAlerts, deliverDue, routeBatch, VersionCache } from "@fluxwren/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let vendor: FakeVendor;
let clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
  vendor = await fakeVendor();
});
afterAll(async () => {
  await vendor.close();
  await h.close();
});

// Routes until the queue is empty, then sends what is due.
async function route() {
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const deps = { db: h.t.db, versions, catalogue, now: () => clock, secretKey: h.secretKey };
  while ((await routeBatch(deps)) > 0);
  while ((await deliverDue(deps)) > 0);
}

// A shop with a form tool that signs its webhooks like Typeform: "sha256=" and base64.
const SETTINGS = { header: "typeform-signature", prefix: "sha256=", encoding: "base64", event: "Form Submitted", id: "event_id", email: "form_response.answers.email", properties: "form_response" };

async function forms(w?: Awaited<ReturnType<typeof h.workspace>>, name = "forms", extra: object = {}) {
  w ??= await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  if (name === "forms") expect((await mia.put(`${w.path}/connections/typeform`, { module: "signed-webhook", secrets: { signingSecret: "whsec-forms" } })).status).toBe(200);
  const made = await mia.post(`${w.path}/sources`, { name, type: "connector", module: "signed-webhook", connection: "typeform", settings: { ...SETTINGS, ...extra } });
  expect(made.status).toBe(201);
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  const send = (body: string, signature?: string) =>
    ingest.request(`/v1/hooks/${made.body.source.id}`, { method: "POST", headers: { "content-type": "application/json", ...(signature !== undefined && { "typeform-signature": signature }) }, body });
  const sign = (body: string, secret = "whsec-forms") => `sha256=${createHmac("sha256", secret).update(body).digest("base64")}`;
  const signed = (body: object) => send(JSON.stringify(body), sign(JSON.stringify(body)));
  const health = async () => (await mia.get(`${w.path}/sources/${made.body.source.id}/health`)).body;
  return { ...w, mia, id: made.body.source.id as string, send, sign, signed, health };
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
  expect(health.rejections.find((x: any) => x.reason === "no id at the id path")).toMatchObject({ count: 1, sample: noId });

  expect((await s.mia.post(`${s.path}/alert-rules`, { name: "Typo", kind: "silence", source: "froms", window: "6h" })).status).toBe(400);
  expect((await s.mia.post(`${s.path}/alert-rules`, { name: "Forms quiet", kind: "silence", source: "forms", window: "6h" })).status).toBe(201);
  const alerting = { db: h.t.db, now: () => clock, secretKey: h.secretKey };
  await checkAlerts(alerting);
  expect((await s.mia.get(`${s.path}/alerts`)).body.alerts).toEqual([]);
  clock = new Date(clock.getTime() + 7 * 3_600_000);
  await checkAlerts(alerting);
  expect((await s.mia.get(`${s.path}/alerts`)).body.alerts.map((a: any) => a.message)).toEqual(["Forms quiet: nothing has come from forms in the last 6h"]);
});

test("B210 two connector sources with the same record id make two events, and a person known only by email reaches a vendor keyed by id", async () => {
  const a = await forms();
  const b = await forms(a, "quiz");
  const ph = { module: "posthog", settings: { host: new URL(vendor.url).origin, apiKey: "phc_test" } };
  expect((await a.mia.put(`${a.path}/draft`, { config: { v: 1, destinations: { ph } } })).status).toBe(200);
  expect((await a.mia.post(`${a.path}/publish`)).status).toBe(200);
  const sent = vendor.requests.length;
  const body = { event_id: "1", form_response: { answers: { email: "dee@shop.example" } } };
  await a.signed(body);
  await b.signed(body);
  await route();

  const listed = (await a.mia.get(`${a.path}/events?name=${encodeURIComponent("Form Submitted")}`)).body.events;
  expect(new Set(listed.map((e: any) => e.eventId)).size).toBe(2);
  const profile = (await a.mia.get(`${a.path}/profiles?email=dee@shop.example`)).body.profile;
  const ids = vendor.requests.slice(sent).flatMap((r) => r.body.batch ?? [r.body]).map((e: any) => e.distinct_id);
  expect(ids).toEqual([profile.id, profile.id]);
});

test("B59 a webhook field grants or denies its purpose on the profile, under the source's name, and gates what the profile's events reach", async () => {
  const s = await forms(undefined, "forms", { consent: { marketing: "form_response.answers.ads_ok" }, timestamp: "form_response.submitted_at" });
  const hook = { module: "webhook", settings: { url: vendor.url }, purposes: ["marketing"] };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations: { ads: hook } } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const at = (minutes: number) => new Date(clock.getTime() - minutes * 60_000).toISOString();
  const latest = async () => {
    const [e] = (await s.mia.get(`${s.path}/events?name=${encodeURIComponent("Form Submitted")}`)).body.events;
    return (await s.mia.get(`${s.path}/events/${e.eventId}`)).body.deliveries[0].status;
  };

  await s.signed({ event_id: "c1", form_response: { submitted_at: at(10), answers: { email: "eli@shop.example", ads_ok: true } } });
  await route();
  let p = (await s.mia.get(`${s.path}/profiles?email=eli@shop.example`)).body.profile;
  expect(p.consent).toEqual({ marketing: expect.objectContaining({ granted: true, source: "forms", at: at(10) }) });
  expect(await latest()).not.toBe("skipped");

  // An older submission arriving late never outdates the newer choice.
  await s.signed({ event_id: "c0", form_response: { submitted_at: at(60), answers: { email: "eli@shop.example", ads_ok: false } } });
  await s.signed({ event_id: "c2", form_response: { submitted_at: at(5), answers: { email: "eli@shop.example", ads_ok: false } } });
  await route();
  p = (await s.mia.get(`${s.path}/profiles?email=eli@shop.example`)).body.profile;
  expect(p.consent.marketing).toMatchObject({ granted: false, at: at(5) });
  expect(Object.keys(p.consent)).toEqual(["marketing"]);
});
