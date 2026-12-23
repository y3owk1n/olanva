import { createHmac } from "node:crypto";
import { deriveEventId } from "@olanva/ids";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { expect, test } from "vitest";
import { app, clock, h, route, setClock, useApp, vendor } from "./connected.js";

useApp();

test("B181 a Shopify orders/create webhook becomes one Order Completed with the order id as its dedupKey, one event with the storefront's own", async () => {
  const s = await app("shopify", { webhookSecret: "shpss_key" });
  const hook = { module: "webhook", settings: { url: vendor.url } };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations: { hook } } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  // As Shopify sends it: ids past 2^53 as JSON numbers, money as decimal text.
  const order = `{"id":820982911946154508,"admin_graphql_api_id":"gid://shopify/Order/820982911946154508","email":"jon@example.com","created_at":"2026-12-20T10:00:00-05:00","currency":"USD","total_price":"404.95","phone":null,"customer":{"id":115310627314723954,"email":"jon@example.com","phone":null},"line_items":[{"id":866550311766439020,"product_id":632910392,"variant_id":null,"sku":"SKU2006-001","title":"IPod Nano","quantity":1,"price":"199.00"}]}`;
  const sign = (b: string, key = "shpss_key") => createHmac("sha256", key).update(b).digest("base64");
  expect(
    (await s.send(order, { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sign(order, "other") })).status,
  ).toBe(401);
  expect(
    (await s.send(order, { "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sign(order) })).status,
  ).toBe(200);
  // A topic nobody mapped is answered, so Shopify does not retry it.
  await expect(
    (await s.send(order, { "x-shopify-topic": "orders/cancelled", "x-shopify-hmac-sha256": sign(order) })).json(),
  ).resolves.toMatchObject({ ignored: expect.any(String) });
  // The storefront's server sends the same order with the order id as its dedupKey (B22).
  const web = await seedSource(h.t.db, "server", [], s.ws, "store");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const storefront = {
    type: "track",
    event: "Order Completed",
    userId: "u-jon",
    messageId: deriveEventId(s.ws, "Order Completed", "820982911946154508"),
    properties: { order_id: "820982911946154508", total: 404.95 },
  };
  expect(
    (
      await ingest.request("/v1/batch", {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${web.writeKey}:${web.secret}`)}` },
        body: JSON.stringify({ batch: [storefront] }),
      })
    ).status,
  ).toBe(200);
  await route();

  const listed = await s.events("Order Completed");
  expect(new Set(listed.map((e) => e.eventId))).toEqual(new Set([storefront.messageId]));
  const detail = await s.body(storefront.messageId);
  expect(detail.deliveries.filter((d: any) => d.destination === "hook" && d.status !== "skipped")).toHaveLength(1);
  const fromShopify = detail.copies.find((c: any) => c.body.context?.externalIds);
  expect(fromShopify.body).toMatchObject({
    timestamp: "2026-12-20T15:00:00.000Z",
    properties: {
      order_id: "820982911946154508",
      total: 404.95,
      currency: "USD",
      products: [{ product_id: "632910392", sku: "SKU2006-001", quantity: 1, price: 199 }],
    },
    context: {
      traits: { email: "jon@example.com" },
      externalIds: [{ type: "shopify_customer_id", id: "115310627314723954" }],
    },
  });
  // The store knew the user and Shopify the email, and it is one order (B375).
  expect(
    (await s.mia.get(`${s.path}/profiles?shopify_customer_id=115310627314723954`)).body.profile.identifiers
      .map((i: any) => i.type)
      .sort(),
  ).toEqual(["email", "shopify_customer_id", "user_id"]);
});

test("B182 a Stripe invoice.paid or checkout.session.completed becomes the mapped event in the currency's own units, with the Stripe customer as an identifier", async () => {
  const s = await app("stripe", { signingSecret: "whsec_test" });
  const now = () => Math.floor(clock.getTime() / 1000);
  const signed = (event: object, t = now()) => {
    const b = JSON.stringify(event);
    return s.send(b, {
      "stripe-signature": `t=${t},v1=${"0".repeat(64)},v1=${createHmac("sha256", "whsec_test").update(`${t}.${b}`).digest("hex")}`,
    });
  };
  const evt = (type: string, object: object) => ({ id: `evt_${type}`, type, created: now(), data: { object } });

  // A one-time payment with an invoice, and that invoice's own invoice.paid: one order.
  const session = {
    id: "cs_1",
    object: "checkout.session",
    mode: "payment",
    payment_status: "paid",
    invoice: "in_1",
    amount_total: 129900,
    currency: "usd",
    customer: "cus_1",
    customer_details: { email: "kim@shop.example", phone: null },
  };
  expect((await signed(evt("checkout.session.completed", session))).status).toBe(200);
  expect(
    (
      await signed(
        evt("invoice.paid", {
          id: "in_1",
          amount_paid: 129900,
          currency: "usd",
          customer: "cus_1",
          customer_email: "kim@shop.example",
        }),
      )
    ).status,
  ).toBe(200);
  // A subscription's checkout is left to its invoice.paid, which counts in yen as yen.
  const sub = await signed(
    evt("checkout.session.completed", { ...session, id: "cs_2", mode: "subscription", invoice: "in_2" }),
  );
  expect(await sub.json()).toMatchObject({ ignored: expect.any(String) });
  expect(
    (await signed(evt("invoice.paid", { id: "in_2", amount_paid: 5000, currency: "jpy", customer: "cus_1" }))).status,
  ).toBe(200);
  // A signature from more than five minutes ago is refused.
  expect((await signed(evt("invoice.paid", { id: "in_3", amount_paid: 1, currency: "usd" }), now() - 600)).status).toBe(
    401,
  );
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

test("B269 a refund from Shopify, Stripe or WooCommerce is its own event, about whoever the order was, with only what was paid back", async () => {
  const taken = async (s: Awaited<ReturnType<typeof app>>) => {
    const list = await s.events("Order Refunded");
    return Promise.all(list.map(async (e) => (await s.body(e.eventId)).copies[0].body));
  };
  const sales = async (s: Awaited<ReturnType<typeof app>>) =>
    (await s.mia.get(`${s.path}/performance?days=90`)).body.totals.sales;
  const today = new Date(clock.getTime() - 3_600_000).toISOString();

  // Shopify's refund has the order's id and nobody's name. Restocking with no money back is none.
  const shopify = await app("shopify", { webhookSecret: "shpss_key" });
  const push = (topic: string, body: string) =>
    shopify.send(body, {
      "x-shopify-topic": topic,
      "x-shopify-hmac-sha256": createHmac("sha256", "shpss_key").update(body).digest("base64"),
    });
  await push(
    "orders/create",
    `{"id":820982911946154508,"email":"jon@example.com","created_at":"${today}","currency":"USD","total_price":"404.95","line_items":[]}`,
  );
  await route();
  const refund = (id: number, transactions: string) =>
    `{"id":${id},"order_id":820982911946154508,"created_at":"${today}","note":"wrong size","user_id":799407056,"transactions":[${transactions}]}`;
  await push(
    "refunds/create",
    refund(
      1,
      `{"kind":"refund","status":"success","amount":"100.00","currency":"USD"},{"kind":"refund","status":"failure","amount":"100.00","currency":"USD"}`,
    ),
  );
  await push("refunds/create", refund(1, `{"kind":"refund","status":"success","amount":"100.00","currency":"USD"}`));
  await expect((await push("refunds/create", refund(2, ""))).json()).resolves.toMatchObject({
    ignored: "nothing was paid back",
  });
  await route();
  expect(await taken(shopify)).toEqual([
    expect.objectContaining({
      properties: { order_id: "820982911946154508", refund_id: "1", total: 100, currency: "USD" },
      context: expect.objectContaining({ traits: { email: "jon@example.com" } }),
    }),
  ]);
  expect(await sales(shopify)).toBeCloseTo(304.95, 6);
  // One paid on delivery, cancelled before any money was taken. A paid one waits for its refund.
  const cod = (status: string, more = "") =>
    `{"id":77,"email":"mo@example.com","created_at":"${today}","cancelled_at":"${today}","currency":"USD","total_price":"50.00","financial_status":"${status}","line_items":[]${more}}`;
  await push("orders/create", cod("pending"));
  await expect((await push("orders/create", cod("paid", `,"test":true`))).json()).resolves.toMatchObject({
    ignored: "a test order",
  });
  await route();
  expect(await sales(shopify)).toBeCloseTo(354.95, 6);
  await expect((await push("orders/cancelled", cod("refunded"))).json()).resolves.toMatchObject({
    ignored: expect.any(String),
  });
  await push("orders/cancelled", cod("pending"));
  await route();
  expect(await sales(shopify)).toBeCloseTo(304.95, 6);

  // Stripe's names only the payment.
  const stripe = await app("stripe", { signingSecret: "whsec_test" });
  const now = Math.floor(clock.getTime() / 1000);
  const signed = (type: string, object: object) => {
    const body = JSON.stringify({ id: `evt_${type}`, type, created: now, data: { object } });
    return stripe.send(body, {
      "stripe-signature": `t=${now},v1=${createHmac("sha256", "whsec_test").update(`${now}.${body}`).digest("hex")}`,
    });
  };
  await signed("checkout.session.completed", {
    id: "cs_9",
    mode: "payment",
    payment_status: "paid",
    payment_intent: "pi_9",
    amount_total: 5000,
    currency: "usd",
    customer: "cus_9",
    customer_details: { email: "kim@shop.example" },
  });
  await route();
  await signed("refund.created", {
    id: "re_1",
    amount: 1250,
    currency: "usd",
    payment_intent: "pi_9",
    charge: "ch_9",
    status: "succeeded",
  });
  await expect(
    (
      await signed("refund.created", {
        id: "re_2",
        amount: 100,
        currency: "usd",
        payment_intent: "pi_9",
        status: "failed",
      })
    ).json(),
  ).resolves.toMatchObject({ ignored: "the refund failed" });
  await route();
  expect(await taken(stripe)).toEqual([
    expect.objectContaining({
      properties: { order_id: "cs_9", refund_id: "re_1", payment_id: "pi_9", total: 12.5, currency: "USD" },
    }),
  ]);
  expect(await sales(stripe)).toBeCloseTo(37.5, 6);
  expect((await stripe.mia.get(`${stripe.path}/profiles?email=kim@shop.example`)).status).toBe(200);
  // An invoice doesn't say how it was paid, and Stripe says that apart.
  await signed("invoice.paid", {
    id: "in_9",
    amount_paid: 9000,
    currency: "usd",
    customer: "cus_9",
    billing_reason: "subscription_create",
  });
  await signed("invoice_payment.paid", {
    id: "inpay_9",
    invoice: "in_9",
    payment: { type: "payment_intent", payment_intent: "pi_10" },
  });
  await route();
  await signed("refund.created", {
    id: "re_3",
    amount: 9000,
    currency: "usd",
    payment_intent: "pi_10",
    status: "succeeded",
  });
  await route();
  expect((await taken(stripe)).map((e) => e.properties.order_id).sort()).toEqual(["cs_9", "in_9"]);
  expect(await sales(stripe)).toBeCloseTo(37.5, 6);

  // WooCommerce lists every refund on the order each time it changes, as a minus.
  const woo = await app("woocommerce", { webhookSecret: "wc-key" });
  const order = async (status: string, refunds: object[]) => {
    const body = JSON.stringify({
      id: 727,
      status,
      currency: "EUR",
      total: "30.00",
      date_created_gmt: today.slice(0, 19),
      date_paid_gmt: today.slice(0, 19),
      date_modified_gmt: today.slice(0, 19),
      billing: { email: "ida@shop.example" },
      line_items: [],
      refunds,
    });
    expect(
      (
        await woo.send(body, {
          "x-wc-webhook-topic": "order.updated",
          "x-wc-webhook-signature": createHmac("sha256", "wc-key").update(body).digest("base64"),
        })
      ).status,
    ).toBe(200);
  };
  await order("completed", []);
  await order("completed", [{ id: 801, reason: "", total: "-10.00" }]);
  await order("refunded", [
    { id: 802, reason: "all of it", total: "-20.00" },
    { id: 801, reason: "", total: "-10.00" },
  ]);
  await route();
  expect((await taken(woo)).map((e) => e.properties.total).sort()).toEqual([10, 20]);
  expect(await sales(woo)).toBeCloseTo(0, 6);
  // One nobody paid for never counted, so nothing comes off for it.
  const body = JSON.stringify({
    id: 728,
    status: "cancelled",
    payment_method: "bacs",
    currency: "EUR",
    total: "12.00",
    date_paid_gmt: null,
    billing: {},
    line_items: [],
    refunds: [],
  });
  const sent = await woo.send(body, {
    "x-wc-webhook-topic": "order.updated",
    "x-wc-webhook-signature": createHmac("sha256", "wc-key").update(body).digest("base64"),
  });
  expect(await sent.json()).toMatchObject({ ignored: expect.any(String) });
});

test("B373 an order from Shopify, Stripe or WooCommerce is of the visit that made it, by the visitor's id it carries or by how the shop says they came", async () => {
  const today = new Date(clock.getTime() - 3_600_000).toISOString();
  const id = "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d";
  const last = async (s: Awaited<ReturnType<typeof app>>, name = "Order Completed") =>
    (await s.body((await s.events(name))[0]!.eventId)).copies[0].body;
  const channels = async (s: Awaited<ReturnType<typeof app>>) =>
    (await s.mia.get(`${s.path}/performance?days=7`)).body.channels
      .filter((c: any) => c.orders)
      .map((c: any) => [c.channel, c.orders]);

  const shopify = await app("shopify", { webhookSecret: "shpss_key" });
  const push = (o: object) => {
    const body = JSON.stringify({ created_at: today, currency: "USD", total_price: "20.00", line_items: [], ...o });
    return shopify.send(body, {
      "x-shopify-topic": "orders/create",
      "x-shopify-shop-domain": "fern.myshopify.com",
      "x-shopify-hmac-sha256": createHmac("sha256", "shpss_key").update(body).digest("base64"),
    });
  };
  await push({
    id: 1,
    note_attributes: [
      { name: "gift", value: "yes" },
      { name: "__olanva", value: id },
    ],
    browser_ip: "203.0.113.9",
    client_details: { user_agent: "Mozilla/5.0" },
    landing_site: "/?utm_source=google",
  });
  await route();
  expect(await last(shopify)).toMatchObject({
    anonymousId: id,
    context: {
      ip: "203.0.113.9",
      userAgent: "Mozilla/5.0",
      page: { url: "https://fern.myshopify.com/?utm_source=google" },
    },
  });
  expect((await last(shopify)).context.arrived).toBeUndefined();
  // With no id, the page they first came to says which campaign it was. A sale at the till is one.
  await push({
    id: 2,
    email: "li@example.com",
    landing_site: "/products/fern?utm_source=facebook&utm_medium=paid_social&utm_campaign=Spring",
    referring_site: "https://www.facebook.com/",
  });
  await push({ id: 3, email: "mo@example.com", source_name: "pos", landing_site: "/" });
  await route();
  expect(await channels(shopify)).toEqual(expect.arrayContaining([["Paid social", 1]]));
  const till = (
    await Promise.all(
      (await shopify.events("Order Completed")).map(async (e) => (await shopify.body(e.eventId)).copies[0].body),
    )
  ).find((b) => b.properties.order_id === "3");
  expect(till.context).toMatchObject({ offline: "store" });
  expect(till.context.page).toBeUndefined();

  const stripe = await app("stripe", { signingSecret: "whsec_test" });
  const now = Math.floor(clock.getTime() / 1000);
  const signed = async (type: string, object: object) => {
    const body = JSON.stringify({ id: `evt_${type}`, type, created: now, data: { object } });
    return (
      await stripe.send(body, {
        "stripe-signature": `t=${now},v1=${createHmac("sha256", "whsec_test").update(`${now}.${body}`).digest("hex")}`,
      })
    ).json();
  };
  const session = { payment_status: "paid", amount_total: 5000, currency: "usd" };
  // The checkout of a subscription says who, and its invoice how much.
  await signed("checkout.session.completed", {
    ...session,
    id: "cs_1",
    mode: "subscription",
    customer: "cus_1",
    client_reference_id: id,
    customer_details: { email: "kim@shop.example" },
  });
  await signed("invoice.paid", { id: "in_1", amount_paid: 5000, currency: "usd", customer: "cus_1" });
  await route();
  const kim = (await stripe.mia.get(`${stripe.path}/profiles?anonymous_id=${id}`)).body.profile;
  expect(kim.identifiers.map((i: any) => i.type).sort()).toEqual(["anonymous_id", "email", "stripe_customer_id"]);
  // A shop's own reference is no visitor. A card saved and a free trial's invoice are no sale, and a bank payment is once it is through.
  expect(
    await signed("checkout.session.completed", { id: "cs_2", mode: "setup", payment_status: "no_payment_required" }),
  ).toMatchObject({ ignored: expect.any(String) });
  expect(
    await signed("invoice.paid", { id: "in_2", amount_paid: 0, currency: "usd", customer: "cus_2" }),
  ).toMatchObject({ ignored: expect.any(String) });
  expect(
    await signed("checkout.session.completed", { ...session, id: "cs_3", mode: "payment", payment_status: "unpaid" }),
  ).toMatchObject({ ignored: "not paid yet" });
  await signed("checkout.session.async_payment_succeeded", {
    ...session,
    id: "cs_3",
    mode: "payment",
    client_reference_id: "cart 42",
    customer_details: { email: "lu@shop.example" },
  });
  await route();
  const orders = await Promise.all(
    (await stripe.events("Order Completed")).map(async (e) => (await stripe.body(e.eventId)).copies[0].body),
  );
  expect(orders.map((o) => [o.properties.order_id, o.anonymousId]).sort()).toEqual([
    ["cs_3", undefined],
    ["in_1", undefined],
  ]);

  const woo = await app("woocommerce", { webhookSecret: "wc-key" });
  const body = JSON.stringify({
    id: 9,
    status: "processing",
    currency: "EUR",
    total: "30.00",
    date_created_gmt: today.slice(0, 19),
    billing: { email: "ida@shop.example", city: "Rome", country: "IT" },
    line_items: [],
    refunds: [],
    customer_ip_address: "203.0.113.7",
    customer_user_agent: "Mozilla/5.0",
    meta_data: [
      ["utm_source", "google"],
      ["utm_medium", "cpc"],
      ["utm_campaign", "Spring"],
      ["session_entry", "https://fern.example/"],
      ["referrer", "https://www.google.com/"],
    ].map(([k, value]) => ({ key: `_wc_order_attribution_${k}`, value })),
  });
  await woo.send(body, {
    "x-wc-webhook-topic": "order.created",
    "x-wc-webhook-signature": createHmac("sha256", "wc-key").update(body).digest("base64"),
  });
  await route();
  expect(await channels(woo)).toEqual([["Paid search", 1]]);
});

test("B374 a subscription's next payment counts as money and goes to no ad tool, and one of no amount is nothing", async () => {
  const s = await app("stripe", { signingSecret: "whsec_test" });
  await s.mia.put(`${s.path}/connections/meta`, { module: "meta", secrets: { accessToken: "EAAB".padEnd(30, "x") } });
  const destinations = {
    hook: { module: "webhook", settings: { url: vendor.url } },
    meta: { module: "meta", settings: { pixelId: "1234567890" }, connection: "meta", purposes: [] },
  };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const now = Math.floor(clock.getTime() / 1000);
  for (const [id, billing_reason] of [
    ["in_1", "subscription_create"],
    ["in_2", "subscription_cycle"],
  ]) {
    const body = JSON.stringify({
      type: "invoice.paid",
      created: now,
      data: {
        object: {
          id,
          billing_reason,
          amount_paid: 900,
          currency: "usd",
          customer: "cus_1",
          customer_email: "kim@shop.example",
        },
      },
    });
    await s.send(body, {
      "stripe-signature": `t=${now},v1=${createHmac("sha256", "whsec_test").update(`${now}.${body}`).digest("hex")}`,
    });
  }
  await route();
  expect((await s.mia.get(`${s.path}/performance?days=7`)).body.totals.sales).toBeCloseTo(18, 6);
  const went = Object.fromEntries(
    await Promise.all(
      (await s.events("Order Completed")).map(async (e) => {
        const b = await s.body(e.eventId);
        return [b.copies[0].body.properties.order_id, b.deliveries.map((d: any) => d.destination).sort()];
      }),
    ),
  );
  expect(went).toEqual({ in_1: ["hook", "meta"], in_2: ["hook"] });
});

test("B220 a paid WooCommerce order becomes one Order Completed however many updates follow, a refund one Order Refunded, and the save ping is answered", async () => {
  setClock(new Date());
  const s = await app("woocommerce", { webhookSecret: "wc&secret" });
  const hook = { module: "webhook", settings: { url: vendor.url } };
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, destinations: { hook } } })).status).toBe(200);
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const sign = (b: string, key = "wc&secret") => createHmac("sha256", key).update(b).digest("base64");
  const order = (status: string) =>
    JSON.stringify({
      id: 727,
      status,
      currency: "EUR",
      total: "29.35",
      customer_id: 0,
      date_created_gmt: "2026-12-20T10:00:00",
      date_paid_gmt: status === "pending" ? null : "2026-12-20T10:01:00",
      date_modified_gmt: "2026-12-20T12:00:00",
      billing: { first_name: "Ida", last_name: "Berg", email: "ida@shop.example", phone: "" },
      line_items: [
        {
          id: 315,
          name: "Mug",
          product_id: 93,
          variation_id: 0,
          quantity: 2,
          sku: "MUG-1",
          price: 12.5,
          total: "25.00",
        },
      ],
    });
  const send = (topic: string, body: string, key?: string) =>
    s.send(body, { "x-wc-webhook-topic": topic, "x-wc-webhook-signature": sign(body, key) });

  // The unsigned ping when the webhook is saved, then an unpaid order.
  const ping = await s.send("webhook_id=42", {});
  expect(ping.status).toBe(200);
  await expect(ping.json()).resolves.toMatchObject({ ignored: expect.any(String) });
  await expect((await send("order.created", order("pending"))).json()).resolves.toMatchObject({
    ignored: expect.stringContaining("pending"),
  });
  expect((await send("order.updated", order("processing"), "other")).status).toBe(401);
  for (const status of ["processing", "processing", "completed"])
    expect((await send("order.updated", order(status))).status).toBe(200);
  expect((await send("order.updated", order("refunded"))).status).toBe(200);
  await route();

  const [paid, ...more] = await s.events("Order Completed");
  expect(more).toHaveLength(0);
  expect((await s.body(paid.eventId)).copies[0].body).toMatchObject({
    timestamp: "2026-12-20T10:01:00.000Z",
    properties: {
      order_id: "727",
      total: 29.35,
      currency: "EUR",
      products: [{ product_id: "93", sku: "MUG-1", name: "Mug", quantity: 2, price: 12.5 }],
    },
    context: { traits: { email: "ida@shop.example", firstName: "Ida", lastName: "Berg" } },
  });
  expect(await s.events("Order Refunded")).toHaveLength(1);
});
