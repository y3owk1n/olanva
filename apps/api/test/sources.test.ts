import { createHmac } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { deriveEventId } from "@fluxwren/ids";
import { fakeVendor, seedSource, type FakeVendor } from "@fluxwren/testkit";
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

// A connected app of any kind: its source and a way to call its webhook address.
async function app(module: string, secrets: Record<string, string>, settings: object = {}) {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  expect((await mia.put(`${w.path}/connections/${module}`, { module, secrets })).status).toBe(200);
  const made = await mia.post(`${w.path}/sources`, { name: module, type: "connector", module, connection: module, settings });
  expect(made.status).toBe(201);
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  const send = (body: string, headers: Record<string, string>) => ingest.request(`/v1/hooks/${made.body.source.id}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
  const events = async (name: string) => (await mia.get(`${w.path}/events?name=${encodeURIComponent(name)}`)).body.events as any[];
  const body = async (eventId: string) => (await mia.get(`${w.path}/events/${eventId}`)).body;
  return { ...w, mia, send, events, body };
}

test("B181 a Shopify orders/create webhook becomes one Order Completed with the order id as its dedupKey, one event with the storefront's own", async () => {
  const s = await app("shopify", { webhookSecret: "shpss_key" });
  const hook = { module: "webhook", settings: { url: vendor.url } };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations: { hook } } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  // As Shopify sends it: ids past 2^53 as JSON numbers, money as decimal text.
  const order = `{"id":820982911946154508,"admin_graphql_api_id":"gid://shopify/Order/820982911946154508","email":"jon@example.com","created_at":"2026-12-20T10:00:00-05:00","currency":"USD","total_price":"404.95","phone":null,"customer":{"id":115310627314723954,"email":"jon@example.com","phone":null},"line_items":[{"id":866550311766439020,"product_id":632910392,"variant_id":null,"sku":"SKU2006-001","title":"IPod Nano","quantity":1,"price":"199.00"}]}`;
  const sign = (b: string, key = "shpss_key") => createHmac("sha256", key).update(b).digest("base64");
  expect((await s.send(order, { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sign(order, "other") })).status).toBe(401);
  expect((await s.send(order, { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sign(order) })).status).toBe(200);
  // A topic nobody mapped is answered, so Shopify does not retry it.
  await expect((await s.send(order, { "x-shopify-topic": "orders/cancelled", "x-shopify-hmac-sha256": sign(order) })).json()).resolves.toMatchObject({ ignored: expect.any(String) });
  // The storefront's server sends the same order with the order id as its dedupKey (B22).
  const web = await seedSource(h.t.db, "server", [], s.ws, "store");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const storefront = { type: "track", event: "Order Completed", userId: "u-jon", messageId: deriveEventId(s.ws, "Order Completed", "820982911946154508"), properties: { order_id: "820982911946154508", total: 404.95 } };
  expect((await ingest.request("/v1/batch", { method: "POST", headers: { authorization: `Basic ${btoa(`${web.writeKey}:${web.secret}`)}` }, body: JSON.stringify({ batch: [storefront] }) })).status).toBe(200);
  await route();

  const listed = await s.events("Order Completed");
  expect(new Set(listed.map((e) => e.eventId))).toEqual(new Set([storefront.messageId]));
  const detail = await s.body(storefront.messageId);
  expect(detail.deliveries.filter((d: any) => d.destination === "hook" && d.status !== "skipped")).toHaveLength(1);
  const fromShopify = detail.copies.find((c: any) => c.body.context?.externalIds);
  expect(fromShopify.body).toMatchObject({
    timestamp: "2026-12-20T15:00:00.000Z",
    properties: { order_id: "820982911946154508", total: 404.95, currency: "USD", products: [{ product_id: "632910392", sku: "SKU2006-001", quantity: 1, price: 199 }] },
    context: { traits: { email: "jon@example.com" }, externalIds: [{ type: "shopify_customer_id", id: "115310627314723954" }] },
  });
  expect((await s.mia.get(`${s.path}/profiles?shopify_customer_id=115310627314723954`)).body.profile.identifiers.map((i: any) => i.type).sort()).toEqual(["email", "shopify_customer_id"]);
});

test("B182 a Stripe invoice.paid or checkout.session.completed becomes the mapped event in the currency's own units, with the Stripe customer as an identifier", async () => {
  const s = await app("stripe", { signingSecret: "whsec_test" });
  const now = () => Math.floor(clock.getTime() / 1000);
  const signed = (event: object, t = now()) => {
    const b = JSON.stringify(event);
    return s.send(b, { "stripe-signature": `t=${t},v1=${"0".repeat(64)},v1=${createHmac("sha256", "whsec_test").update(`${t}.${b}`).digest("hex")}` });
  };
  const evt = (type: string, object: object) => ({ id: `evt_${type}`, type, created: now(), data: { object } });

  // A one-time payment with an invoice, and that invoice's own invoice.paid: one order.
  const session = { id: "cs_1", object: "checkout.session", mode: "payment", payment_status: "paid", invoice: "in_1", amount_total: 129900, currency: "usd", customer: "cus_1", customer_details: { email: "kim@shop.example", phone: null } };
  expect((await signed(evt("checkout.session.completed", session))).status).toBe(200);
  expect((await signed(evt("invoice.paid", { id: "in_1", amount_paid: 129900, currency: "usd", customer: "cus_1", customer_email: "kim@shop.example" }))).status).toBe(200);
  // A subscription's checkout is left to its invoice.paid, which counts in yen as yen.
  const sub = await signed(evt("checkout.session.completed", { ...session, id: "cs_2", mode: "subscription", invoice: "in_2" }));
  expect(await sub.json()).toMatchObject({ ignored: expect.any(String) });
  expect((await signed(evt("invoice.paid", { id: "in_2", amount_paid: 5000, currency: "jpy", customer: "cus_1" }))).status).toBe(200);
  // A signature from more than five minutes ago is refused.
  expect((await signed(evt("invoice.paid", { id: "in_3", amount_paid: 1, currency: "usd" }), now() - 600)).status).toBe(401);
  await route();

  const orders = await s.events("Order Completed");
  const totals = await Promise.all(orders.map(async (e) => (await s.body(e.eventId)).copies[0].body.properties));
  expect(totals.sort((a, b) => a.order_id.localeCompare(b.order_id))).toEqual([
    { order_id: "in_1", total: 1299, currency: "USD" },
    { order_id: "in_2", total: 5000, currency: "JPY" },
  ]);
  const p = (await s.mia.get(`${s.path}/profiles?stripe_customer_id=cus_1`)).body.profile;
  expect(p.identifiers.map((i: any) => i.type).sort()).toEqual(["email", "stripe_customer_id"]);
});
