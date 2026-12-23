import { z } from "zod";
import { defineDestination, resultFromResponse, type Issue, type Result, type SendContext } from "@olanva/plugin-kit";
import { CHATGPT_EVENTS, CHATGPT_TYPES, mapChatGpt, type ChatGptEvent, type ChatGptSettings } from "./map.js";

const EVENTS = "https://bzr.openai.com/v1/events";

const settings: z.ZodType<ChatGptSettings> = z.object({
  pixelId: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{4,100}$/, "the pixel id, as Ads Manager shows it")
    .meta({ title: "Pixel id", description: "In ChatGPT Ads Manager, under Conversions." }),
  apiKey: z.string().trim().min(20).meta({
    title: "Conversions API key",
    description: "In ChatGPT Ads Manager, under Conversions, made for this pixel.",
  }),
});

// One event OpenAI can't take fails all that came with it, and its answer isn't documented to say which.
// So the batch is halved until the bad one stands alone.
async function send(list: ChatGptEvent[], s: ChatGptSettings, ctx: SendContext): Promise<Result[]> {
  let r: Result;
  try {
    const res = await ctx.fetch(`${EVENTS}?pid=${encodeURIComponent(s.pixelId)}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${s.apiKey}` },
      body: JSON.stringify({ validate_only: ctx.test !== undefined, events: list }),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    r = await resultFromResponse(res, ctx.now);
  } catch (err) {
    r = { ok: false, retryable: true, error: { message: `could not reach OpenAI: ${String(err)}` } };
  }
  if (r.ok || r.error.status !== 400 || list.length === 1) return list.map(() => r);
  const half = Math.ceil(list.length / 2);
  return [...(await send(list.slice(0, half), s, ctx)), ...(await send(list.slice(half), s, ctx))];
}

// Not verified against a live ChatGPT Ads account. Built from the docs read 2026-12-23.
export const chatgpt = defineDestination<ChatGptSettings>({
  name: "chatgpt",
  title: "ChatGPT Ads",
  category: "ads",
  purchase: { event: "order_created", names: CHATGPT_EVENTS },
  settings,
  secrets: ["apiKey"],
  defaultPath: "server",
  purposes: ["marketing"],
  map: (e) => mapChatGpt(e),
  hashed: [
    { path: "user.emails_sha256", kind: "email" },
    { path: "user.phone_numbers_sha256", kind: "phone_digits" },
    { path: "user.first_names_sha256", kind: "name_bare" },
    { path: "user.last_names_sha256", kind: "name_bare" },
    { path: "user.external_ids_sha256", kind: "id" },
  ],
  // Its click is kept 30 days by its own pixel.
  match: {
    clickIds: ["oppref"],
    cookies: ["__obref", "__oppref"],
    profile: { clickWindowMs: 30 * 86_400_000, ids: ["email", "phone"] },
  },
  testMode: "validate_only",
  guide: [
    "In ChatGPT Ads Manager, open Conversions and create a pixel. Copy its id.",
    "Create a Conversions API key for that pixel and copy it.",
    "Paste both here, then send a test. OpenAI checks the test events without counting them.",
  ],
  validate(payload) {
    const p = payload as ChatGptEvent;
    const issues: Issue[] = [];
    if (p.data["currency"] !== undefined && !/^[A-Z]{3}$/.test(String(p.data["currency"])))
      issues.push({ field: "data.currency", message: "a currency of three letters, such as USD" });
    return issues;
  },
  // Events may be at most 7 days old.
  maxEventAgeMs: 7 * 86_400_000,
  sentLabel: "received by OpenAI",
  errors: [
    {
      match: /api[ _-]?key|unauthori[sz]ed|authentication/i,
      field: "apiKey",
      fix: "Create a new Conversions API key in ChatGPT Ads Manager, under Conversions, for this pixel.",
    },
    { match: /pixel|\bpid\b/i, field: "pixelId", fix: "Check the pixel id in ChatGPT Ads Manager, under Conversions." },
  ],
  browser: true,
  // Its pixel keeps the click from the page an ad opens.
  everyPage: true,
  csp: () => ({
    "script-src": ["bzrcdn.openai.com"],
    "connect-src": ["bzr.openai.com", "bzrcdn.openai.com"],
    "img-src": ["bzr.openai.com"],
  }),
  // OpenAI takes up to 1,000 a request. Fewer, as one bad event fails them all.
  server: { batchSize: 100, send: (payloads, s, ctx) => send(payloads as ChatGptEvent[], s, ctx) },
});

export { CHATGPT_TYPES };

const H = {
  ann: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5",
  u1: "bb82030dbc2bcaba32a90bf2e207a84a856fc5f033b77c480836ab6f77f40f19",
};
const s = { pixelId: "px_123456", apiKey: "k".padEnd(40, "x") };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };

export const fixtures = [
  {
    name: "B353 an order carries its amount in the smallest unit, the click as it came, and the email hashed",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "m-1",
      userId: "u1",
      ...at,
      traits: { email: "Ann@Shop.Example" },
      properties: {
        order_id: "o-1",
        value: 25.99,
        currency: "usd",
        products: [{ product_id: "sku-1", price: 12.5, quantity: 2, name: "Sock" }],
      },
      context: {
        ip: "203.0.113.9",
        userAgent: "Mozilla/5.0",
        page: { url: "https://shop.example/thanks" },
        clickIds: { oppref: "op.A-b_c" },
        cookies: { __obref: "br-1" },
      },
    },
    expected: {
      id: "m-1",
      type: "order_created",
      timestamp_ms: 1796119200000,
      oppref: "op.A-b_c",
      source_url: "https://shop.example/thanks",
      action_source: "web",
      user: {
        emails_sha256: [H.ann],
        external_ids_sha256: [H.u1],
        obref: "br-1",
        ip_address: "203.0.113.9",
        user_agent: "Mozilla/5.0",
      },
      data: {
        type: "contents",
        amount: 2599,
        currency: "USD",
        contents: [{ id: "sku-1", name: "Sock", content_type: "product", quantity: 2, amount: 1250, currency: "USD" }],
      },
    },
  },
  {
    name: "B353 a yen amount has no smaller unit, and a sale in a store is one",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "m-2",
      ...at,
      properties: { value: 1200, currency: "JPY" },
      context: { offline: "store", page: { url: "https://shop.example/" } },
    },
    expected: {
      id: "m-2",
      type: "order_created",
      timestamp_ms: 1796119200000,
      action_source: "physical_store",
      data: { type: "contents", amount: 1200, currency: "JPY" },
    },
  },
  {
    name: "B56 a lead under Global Privacy Control goes opted out",
    settings: s,
    event: {
      type: "track",
      event: "Lead Created",
      messageId: "m-3",
      ...at,
      properties: { form: "Quote" },
      context: {
        page: { url: "https://shop.example/quote" },
        consent: { purposes: ["marketing"], signals: { gpc: true } },
      },
    },
    expected: {
      id: "m-3",
      type: "lead_created",
      timestamp_ms: 1796119200000,
      source_url: "https://shop.example/quote",
      action_source: "web",
      opt_out: true,
      data: { type: "customer_action" },
    },
  },
  {
    name: "B353 an event OpenAI has no name for goes as a custom one",
    settings: s,
    event: { type: "track", event: "Quote Requested!", messageId: "m-4", ...at },
    expected: {
      id: "m-4",
      type: "custom",
      timestamp_ms: 1796119200000,
      custom_event_name: "quote_requested",
      action_source: "other",
      data: { type: "custom" },
    },
  },
  {
    name: "B353 an event whose name is one of OpenAI's goes as that one, and an order needs no amount",
    settings: s,
    event: { type: "track", event: "Order Created", messageId: "m-6", ...at, properties: { order_id: "o-9" } },
    expected: {
      id: "m-6",
      type: "order_created",
      timestamp_ms: 1796119200000,
      action_source: "other",
      data: { type: "contents" },
    },
  },
  {
    name: "an identify has nothing to send",
    settings: s,
    event: { type: "identify", messageId: "m-5" },
    expected: null,
  },
];
