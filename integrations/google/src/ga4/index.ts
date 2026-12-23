import { z } from "zod";
import { defineDestination, resultFromResponse, type Issue, type Result } from "@olanva/plugin-kit";
import { hasGaCookies, mapGa4, type Ga4Request, type Ga4Settings } from "./map.js";

const HOST = { global: "https://www.google-analytics.com", eu: "https://region1.google-analytics.com" };
const RESERVED =
  /^(_|ga_|google_|firebase_)|^(first_visit|session_start|user_engagement|app_remove|app_store_refund|app_store_subscription_cancel|app_store_subscription_renew|click|error|file_download|first_open|form_start|form_submit|in_app_purchase|notification_dismiss|notification_foreground|notification_open|notification_receive|os_update|screen_view|scroll|session_start_with_rollout|user_engagement|video_complete|video_progress|video_start|view_search_results)$/;

const settings: z.ZodType<Ga4Settings> = z.object({
  measurementId: z
    .string()
    .regex(/^G-[A-Z0-9]{4,20}$/, "the measurement id, starting with G-")
    .meta({
      title: "Measurement id",
      description: "In GA4 under Admin, Data streams, your web stream. Starts with G-.",
    }),
  apiSecret: z.string().min(10).meta({
    title: "Measurement Protocol API secret",
    description: "In the same web stream, under Measurement Protocol API secrets: Create.",
  }),
  region: z
    .enum(["global", "eu"])
    .default("global")
    .meta({ title: "Collection region", description: "eu sends server events to Google's EU endpoint." }),
});

// Not verified against a live GA4 property. Built from the docs read 2026-12-21 (prd/research.md).
export const ga4 = defineDestination<Ga4Settings>({
  name: "ga4",
  title: "Google Analytics 4",
  category: "analytics",
  settings,
  secrets: ["apiSecret"],
  // GA4 makes its own client and session ids on the page, so the page is where it belongs (D17).
  defaultPath: "browser",
  purposes: ["analytics"],
  filter: hasGaCookies,
  map: mapGa4,
  hashed: [
    { path: "user_data.sha256_email_address", kind: "email_google" },
    { path: "user_data.sha256_phone_number", kind: "phone" },
  ],
  testMode: "validation_endpoint",
  guide: [
    "In Google Analytics, open Admin, then Data streams, and pick your web stream. Copy the measurement id, which starts with G-.",
    "In the same stream, open Measurement Protocol API secrets, choose Create, and copy the secret.",
    "GA4 runs on the page by default and needs no secret there. The secret is only for events sent from the server.",
  ],
  validate(payload) {
    const p = payload as Ga4Request;
    const e = p.events[0];
    const issues: Issue[] = [];
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(e.name))
      issues.push({
        field: "events.0.name",
        message: "letters, digits and underscores, up to 40, starting with a letter",
      });
    else if (RESERVED.test(e.name))
      issues.push({ field: "events.0.name", message: `${e.name} is reserved by Google Analytics` });
    if (Object.keys(e.params).length > 25) issues.push({ field: "events.0.params", message: "at most 25 parameters" });
    if (e.name === "purchase" && !e.params["transaction_id"])
      issues.push({ field: "events.0.params.transaction_id", message: "a purchase needs an order id" });
    return issues;
  },
  // Older timestamps are moved to 72 hours back.
  maxEventAgeMs: 72 * 3_600_000,
  // The Measurement Protocol answers 204 to anything within its size limit.
  sentLabel: "taken by Google Analytics, which does not check events",
  errors: [
    {
      match: /api_secret|measurement_id/i,
      field: "apiSecret",
      fix: "Check the measurement id and create a new Measurement Protocol API secret in the web stream.",
    },
  ],
  browser: true,
  // Google tells two copies apart by the order id of a purchase, and has nothing to tell others by.
  pairs: ["Order Completed"],
  csp: () => ({
    "script-src": ["www.googletagmanager.com"],
    "img-src": ["www.googletagmanager.com", "*.google-analytics.com", "*.g.doubleclick.net"],
    "connect-src": [
      "www.googletagmanager.com",
      "*.google-analytics.com",
      "*.analytics.google.com",
      "*.g.doubleclick.net",
    ],
  }),
  server: {
    // Each payload is one request, since a request has one client id.
    batchSize: 25,
    async send(payloads, s, ctx) {
      const path = ctx.test ? "/debug/mp/collect" : "/mp/collect";
      const url = `${HOST[s.region]}${path}?measurement_id=${encodeURIComponent(s.measurementId)}&api_secret=${encodeURIComponent(s.apiSecret)}`;
      return Promise.all(
        payloads.map(async (p): Promise<Result> => {
          try {
            const res = await ctx.fetch(url, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(p),
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            });
            const r = await resultFromResponse(res, ctx.now);
            // The debug endpoint answers 200 with what it would refuse (B127).
            const messages = r.ok
              ? ((r.response as { body?: { validationMessages?: { fieldPath?: string; description: string }[] } }).body
                  ?.validationMessages ?? [])
              : [];
            if (messages.length)
              return {
                ok: false,
                retryable: false,
                error: {
                  message: messages.map((m) => m.description).join("; "),
                  ...(messages[0]!.fieldPath && { field: messages[0]!.fieldPath }),
                  body: messages,
                },
              };
            return r;
          } catch (err) {
            return {
              ok: false,
              retryable: true,
              error: { message: `could not reach Google Analytics: ${String(err)}` },
            };
          }
        }),
      );
    },
  },
});

const s = { measurementId: "G-ABC123", apiSecret: "secret-123456" };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };
const cookies = { _ga: "GA1.1.1234567890.1764583200", _ga_ABC123: "GS2.1.s1764583200$o1$g1$t1764583300" };

export const fixtures = [
  {
    name: "B43 a server purchase carries the client and session ids from the GA cookies, with items and a hashed Gmail address",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "m-1",
      userId: "u1",
      ...at,
      traits: { email: "Ann.Lee@Gmail.com", phone: "+1 415 555 0123" },
      properties: {
        order_id: "o-1",
        revenue: 20,
        currency: "usd",
        products: [{ product_id: "sku-1", name: "Sock", price: 10, quantity: 2 }],
      },
      context: { cookies, consent: { purposes: ["necessary", "analytics"] } },
    },
    expected: {
      client_id: "GA1.1.1234567890.1764583200",
      user_id: "u1",
      timestamp_micros: 1796119200000000,
      consent: { ad_user_data: "DENIED", ad_personalization: "DENIED" },
      user_data: {
        sha256_email_address: "16e202bdcd9646af11faa3a5a3b9c07a6303e9629583246f8208e43c529087de",
        sha256_phone_number: "36a2cef4ff9bf7a1abd2a93359136b870393be4106e6c5d19b72ff564f9deca4",
      },
      events: [
        {
          name: "purchase",
          params: {
            currency: "USD",
            value: 20,
            transaction_id: "o-1",
            items: [{ item_id: "sku-1", item_name: "Sock", price: 10, quantity: 2 }],
            session_id: "GS2.1.s1764583200$o1$g1$t1764583300",
            engagement_time_msec: 1,
          },
        },
      ],
    },
  },
  {
    name: "B43 an event with no GA cookies is skipped by the filter",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "m-2",
      anonymousId: "a1",
      properties: { order_id: "o-2" },
    },
    expected: null,
  },
  {
    name: "a page is a page_view, and other names take GA4's form",
    settings: s,
    event: {
      type: "page",
      messageId: "m-3",
      anonymousId: "a1",
      ...at,
      properties: { url: "https://shop.example/p/1", title: "Sock" },
      context: { cookies: { _ga: cookies._ga } },
    },
    expected: {
      client_id: "GA1.1.1234567890.1764583200",
      timestamp_micros: 1796119200000000,
      events: [
        {
          name: "page_view",
          params: { page_location: "https://shop.example/p/1", page_title: "Sock", engagement_time_msec: 1 },
        },
      ],
    },
  },
  {
    name: "an event's own details go as parameters, and never who the person is",
    settings: s,
    event: {
      type: "track",
      event: "Lead Created",
      messageId: "m-9",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: {
        form: "Quote",
        plan: "Pro",
        seats: 5,
        email: "ann@shop.example",
        note: "ask ann@shop.example",
        tags: ["a"],
      },
      context: { cookies: { _ga: "GA1.1.1234567890.1764583200" } },
    },
    expected: {
      client_id: "GA1.1.1234567890.1764583200",
      timestamp_micros: 1796119200000000,
      user_data: { sha256_email_address: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5" },
      events: [{ name: "generate_lead", params: { form: "Quote", plan: "Pro", seats: 5, engagement_time_msec: 1 } }],
    },
  },
];
