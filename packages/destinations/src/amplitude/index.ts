import { z } from "zod";
import { commerce } from "@fluxwren/spec/standard";
import { defineDestination, resultFromResponse, type Issue, type Result, type RoutedEvent, type SendContext } from "../module.js";

// Field names from Amplitude's HTTP V2 API docs, read 2026-12-21 (last updated 2026-11-04).
// Not verified against a live Amplitude project.

export type AmplitudeSettings = { apiKey: string; region: "us" | "eu"; pageEventName: string };

export type AmplitudeEvent = {
  event_type: string;
  user_id?: string;
  device_id?: string;
  time: number;
  insert_id: string;
  event_properties?: Record<string, unknown>;
  user_properties?: Record<string, unknown>;
  ip?: string;
  language?: string;
  user_agent?: string;
  price?: number;
  quantity?: number;
  revenue?: number;
  productId?: string;
  revenueType?: string;
  currency?: string;
};

const HOST = { us: "https://api2.amplitude.com", eu: "https://api.eu.amplitude.com" };

const settings: z.ZodType<AmplitudeSettings> = z.object({
  apiKey: z.string().regex(/^[0-9a-f]{32}$/i, "the project API key, 32 hex digits").meta({ title: "API key", description: "In Amplitude under Settings, then Projects, then your project's General tab." }),
  region: z.enum(["us", "eu"]).default("us").meta({ title: "Data center", description: "eu for a project in Amplitude's EU data center." }),
  pageEventName: z.string().min(1).default("[Amplitude] Page Viewed").meta({ title: "Page view event", description: "The event name page views arrive as. Amplitude's own browser tag uses [Amplitude] Page Viewed." }),
});

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

export function mapAmplitude(e: RoutedEvent, s: AmplitudeSettings): AmplitudeEvent | null {
  if (e.type !== "track" && e.type !== "page" && e.type !== "identify") return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const props = (ev["properties"] ?? {}) as Record<string, unknown>;
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const page = (ctx["page"] ?? {}) as Record<string, unknown>;
  const c = commerce(props);
  const base = {
    ...(str(ev["userId"]) && { user_id: ev["userId"] }),
    ...(str(ev["anonymousId"]) && { device_id: ev["anonymousId"] }),
    time: Number.isNaN(at) ? Date.now() : at,
    insert_id: e.messageId,
    ...(str(ctx["ip"]) && { ip: ctx["ip"] }),
    ...(str(ctx["locale"]) && { language: ctx["locale"] }),
    ...(str(ctx["userAgent"]) && { user_agent: ctx["userAgent"] }),
  };
  if (e.type === "identify") return { event_type: "$identify", ...base, user_properties: { $set: ev["traits"] ?? {} } };
  if (e.type === "page") {
    const pageProps = { ...props, ...(str(page["url"]) && { url: page["url"] }), ...(str(page["path"]) && { path: page["path"] }), ...(str(page["title"]) && { title: page["title"] }), ...(str(page["referrer"]) && { referrer: page["referrer"] }) };
    return { event_type: s.pageEventName, ...base, ...(Object.keys(pageProps).length && { event_properties: pageProps }) };
  }
  // An order carries its revenue, so Amplitude's revenue charts count it.
  const order = e.event === "Order Completed" && c.value !== undefined;
  return {
    event_type: String(e.event),
    ...base,
    ...(Object.keys(props).length && { event_properties: props }),
    ...(order && { revenue: c.value, revenueType: "purchase", ...(c.currency && { currency: c.currency }) }),
  };
}

// Amplitude refuses the whole request when some events are bad, and names them by index.
function named(r: Result): Set<number> {
  const out = new Set<number>();
  if (r.ok || r.error.status !== 400) return out;
  const body = r.error.body as { events_with_invalid_fields?: Record<string, unknown>; events_with_missing_fields?: Record<string, unknown> } | undefined;
  for (const m of [body?.events_with_invalid_fields, body?.events_with_missing_fields])
    for (const v of Object.values(m ?? {})) for (const i of Array.isArray(v) ? v : [v]) if (typeof i === "number") out.add(i);
  return out;
}

async function post(events: unknown[], s: AmplitudeSettings, ctx: SendContext): Promise<Result> {
  try {
    const res = await ctx.fetch(`${HOST[s.region]}/2/httpapi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Our user ids may be shorter than Amplitude's default minimum of 5.
      body: JSON.stringify({ api_key: s.apiKey, events, options: { min_id_length: 1 } }),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    const r = await resultFromResponse(res, ctx.now);
    // A throttled device waits 30 seconds, as Amplitude asks.
    if (!r.ok && r.error.status === 429 && !r.retryAfter) return { ...r, retryAfter: new Date(ctx.now().getTime() + 30_000) };
    return r;
  } catch (err) {
    return { ok: false, retryable: true, error: { message: `could not reach Amplitude: ${String(err)}` } };
  }
}

// Not verified against a live Amplitude project. Built from the docs read 2026-12-21.
export const amplitude = defineDestination<AmplitudeSettings>({
  name: "amplitude",
  title: "Amplitude",
  category: "analytics",
  settings,
  secrets: ["apiKey"],
  defaultPath: "server",
  map: mapAmplitude,
  guide: [
    "In Amplitude, open Settings, then Projects, and pick your project.",
    "Copy the API key from its General tab. Choose eu as the data center if the project is in Amplitude's EU region.",
    "Paste it here. Amplitude has no test mode, so a test send shows up in the project's live events.",
  ],
  validate(payload) {
    const p = payload as AmplitudeEvent;
    const issues: Issue[] = [];
    if (!p.user_id && !p.device_id) issues.push({ field: "user_id", message: "a user id or an anonymous id" });
    if (p.event_type.length > 1024) issues.push({ field: "event_type", message: "an event name of at most 1,024 characters" });
    return issues;
  },
  // Amplitude takes past events with their own time. This is the window we keep for replay.
  maxEventAgeMs: 5 * 365 * 86_400_000,
  sentLabel: "ingested by Amplitude",
  errors: [
    { match: /Invalid API key/i, field: "apiKey", fix: "Copy the API key again from the project's General tab in Amplitude, and check the data center." },
    { match: /Forbidden/i, field: "region", fix: "Amplitude blocked the request. Check the data center matches the project." },
  ],
  server: {
    // Amplitude takes 2,000 events and 1 MB a request.
    batchSize: 500,
    async send(payloads, s, ctx) {
      const r = await post(payloads, s, ctx);
      const bad = named(r);
      if (bad.size === 0 || bad.size >= payloads.length) return payloads.map(() => r);
      // The named events go dead with Amplitude's answer. The rest go again once.
      const dead: Result = { ok: false, retryable: false, error: (r as Extract<Result, { ok: false }>).error };
      const rest = await post(
        payloads.filter((_, i) => !bad.has(i)),
        s,
        ctx,
      );
      return payloads.map((_, i) => (bad.has(i) ? dead : rest));
    },
  },
});

const at = { timestamp: "2026-12-01T10:00:00.000Z" };
const s = { apiKey: "0123456789abcdef0123456789abcdef" };

export const fixtures = [
  {
    name: "B219 an order carries the event id as insert_id, both ids, time in ms and its revenue",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      userId: "u1",
      anonymousId: "a-1",
      ...at,
      properties: { order_id: "o-1", revenue: 20, currency: "usd" },
      context: { ip: "203.0.113.9", locale: "en-US", userAgent: "Mozilla/5.0" },
    },
    expected: {
      event_type: "Order Completed",
      user_id: "u1",
      device_id: "a-1",
      time: 1796119200000,
      insert_id: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      ip: "203.0.113.9",
      language: "en-US",
      user_agent: "Mozilla/5.0",
      event_properties: { order_id: "o-1", revenue: 20, currency: "usd" },
      revenue: 20,
      revenueType: "purchase",
      currency: "USD",
    },
  },
  {
    name: "B219 an identify sets the traits",
    settings: s,
    event: { type: "identify", messageId: "m-2", userId: "u1", ...at, traits: { plan: "pro" } },
    expected: { event_type: "$identify", user_id: "u1", time: 1796119200000, insert_id: "m-2", user_properties: { $set: { plan: "pro" } } },
  },
  {
    name: "a page view goes under the page event name with its address",
    settings: s,
    event: { type: "page", messageId: "m-3", anonymousId: "a-1", ...at, context: { page: { url: "https://shop.example/", path: "/", title: "Shop" } } },
    expected: { event_type: "[Amplitude] Page Viewed", device_id: "a-1", time: 1796119200000, insert_id: "m-3", event_properties: { url: "https://shop.example/", path: "/", title: "Shop" } },
  },
];
