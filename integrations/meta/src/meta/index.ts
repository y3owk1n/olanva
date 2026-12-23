import { createHash } from "node:crypto";
import { z } from "zod";
import { defineDestination, retryAfter, type Issue, type KnownError, type Result } from "@olanva/plugin-kit";
import { mapMeta, META_EVENTS, type MetaEvent, type MetaSettings } from "./map.js";

const GRAPH = "https://graph.facebook.com/v27.0";
// Graph error codes Meta calls temporary or throttling (graph-api/guides/error-handling).
const TEMPORARY = new Set([1, 2, 4, 17, 341, 368, 613, 80000, 80003, 80004, 80014]);
// The token ended or was taken back.
const BAD_TOKEN = 190;

const ERRORS: KnownError[] = [
  {
    match: /access token|OAuthException|session has expired/i,
    field: "accessToken",
    fix: "Generate a new access token in Events Manager, under the dataset's Settings tab, and paste it into the connection.",
  },
  {
    match: /does not exist|unsupported (post|get) request|object with ID/i,
    field: "pixelId",
    fix: "Check the pixel id in Events Manager under Data sources.",
  },
];

const settings: z.ZodType<MetaSettings> = z.object({
  pixelId: z
    .string()
    .regex(/^\d{5,20}$/, "the dataset or pixel id, digits only")
    .meta({ title: "Pixel id", description: "In Events Manager under Data sources. Digits only." }),
  accessToken: z.string().min(20).meta({
    title: "Access token",
    description: "In Events Manager, the dataset's Settings tab, under Conversions API: Generate access token.",
  }),
});

// Not verified against a live Meta dataset. Built from the docs read 2026-12-21 (prd/research.md).
export const meta = defineDestination<MetaSettings>({
  name: "meta",
  title: "Meta",
  category: "ads",
  purchase: { event: "Purchase", names: META_EVENTS },
  settings,
  secrets: ["accessToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  map: mapMeta,
  hashed: [
    { path: "user_data.em", kind: "email" },
    { path: "user_data.ph", kind: "phone_digits" },
    { path: "user_data.fn", kind: "name_plain" },
    { path: "user_data.ln", kind: "name_plain" },
    { path: "user_data.ct", kind: "city" },
    { path: "user_data.st", kind: "state" },
    { path: "user_data.zp", kind: "zip" },
    { path: "user_data.country", kind: "country" },
    { path: "user_data.external_id", kind: "id" },
  ],
  // An event borrows the person's email, phone, lead id and last click (B186, B363). 90 days is
  // the pixel's own _fbc cookie lifetime.
  match: {
    clickIds: ["fbclid"],
    cookies: ["_fbp", "_fbc"],
    profile: { clickWindowMs: 90 * 86_400_000, ids: ["email", "phone", "meta_lead_id"] },
  },
  testMode: "test_event_code",
  guide: [
    "In Meta Events Manager, open Data sources and pick the dataset (pixel) your site uses. Its id is under the name.",
    "Open its Settings tab. Under Conversions API, choose Generate access token, and copy it.",
    "Paste both here. The token is saved encrypted and never shown again.",
  ],
  // Reads the dataset with the token. Not verified against a live dataset.
  async check(s, ctx) {
    try {
      const res = await ctx.fetch(
        `${GRAPH}/${s.pixelId}?fields=id,name&access_token=${encodeURIComponent(s.accessToken)}`,
        ctx.signal ? { signal: ctx.signal } : {},
      );
      const r = await graphResult(res, ctx.now());
      if (r.ok)
        return {
          ok: true,
          message: `Connected to the dataset ${(r.response as { name?: string })?.name ?? s.pixelId}`,
        };
      const known = ERRORS.find((e) => e.match.test(r.error.message));
      return {
        ok: false,
        message: known ? `${r.error.message}. ${known.fix}` : r.error.message,
        ...(known?.field && { field: known.field }),
      };
    } catch (err) {
      return { ok: false, message: `could not reach Meta: ${String(err)}` };
    }
  },
  validate(payload) {
    const p = payload as MetaEvent;
    const issues: Issue[] = [];
    if (!p.event_name || p.event_name.length > 200)
      issues.push({ field: "event_name", message: "an event name of 1 to 200 characters" });
    if (Object.keys(p.user_data).length === 0)
      issues.push({ field: "user_data", message: "at least one customer field, such as an email, IP address or fbp" });
    if (p.event_name === "Purchase" && (p.custom_data?.["value"] === undefined || !p.custom_data?.["currency"])) {
      issues.push({ field: "custom_data.value", message: "a purchase needs a value and a currency" });
    }
    return issues;
  },
  // An event older than 7 days fails the whole request.
  maxEventAgeMs: 7 * 86_400_000,
  // Its offline events page asks for store sales within 62 days. Not tried on a live dataset. A
  // request it refuses is sent again one event at a time, so an old sale never takes others with it.
  offlineMaxEventAgeMs: { store: 62 * 86_400_000 },
  sentLabel: "received by Meta",
  errors: ERRORS,
  browser: true,
  csp: () => ({
    "script-src": ["connect.facebook.net"],
    "img-src": ["www.facebook.com"],
    "connect-src": ["www.facebook.com"],
  }),
  server: {
    batchSize: 1000,
    async send(payloads, s, ctx) {
      let result: Result;
      try {
        const res = await ctx.fetch(`${GRAPH}/${s.pixelId}/events?access_token=${encodeURIComponent(s.accessToken)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: payloads, ...(ctx.test?.code && { test_event_code: ctx.test.code }) }).replace(
            /"lead_id":"(\d+)"/g,
            '"lead_id":$1',
          ),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        result = await graphResult(res, ctx.now());
      } catch (err) {
        result = { ok: false, retryable: true, error: { message: `could not reach Meta: ${String(err)}` } };
      }
      // Meta accepts the valid events of a failed batch that have an event id. The platform
      // resends a failed batch one event at a time, and the event id dedups the repeats.
      return payloads.map(() => result);
    },
  },
});

async function graphResult(res: Response, now: Date): Promise<Result> {
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON, keep the text
  }
  if (res.ok) return { ok: true, response: body };
  const e = body?.error ?? {};
  const code = typeof e.code === "number" ? e.code : undefined;
  const retryable = res.status >= 500 || res.status === 429 || (code !== undefined && TEMPORARY.has(code));
  const after = res.status === 429 ? retryAfter(res.headers.get("retry-after"), now) : undefined;
  const message =
    [e.error_user_title, e.error_user_msg ?? e.message].filter(Boolean).join(": ") || `HTTP ${res.status}`;
  return {
    ok: false,
    retryable,
    ...(code === BAD_TOKEN && { signIn: true }),
    ...(after && { retryAfter: after }),
    error: { message, status: res.status, body },
  };
}

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
// SHA-256 of the normalised values, as Meta receives them.
const H = {
  ann: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5",
  usPhone: "413ba75461ab5f99d36820e561ea97e2bd80f9cb586f7ecea6cf4c496518950a",
  u1: "bb82030dbc2bcaba32a90bf2e207a84a856fc5f033b77c480836ab6f77f40f19",
  gbPhone: "033134b911b137918338415ee3d20a064b24773d36a3b02e8b99fdd3fcd6b4cd",
};
const s = { pixelId: "1234567890", accessToken: "EAAB".padEnd(30, "x") };
const web = { ip: "203.0.113.9", userAgent: "Mozilla/5.0 (Macintosh)", page: { url: "https://shop.example/p/1" } };
const visitor = { client_ip_address: "203.0.113.9", client_user_agent: "Mozilla/5.0 (Macintosh)" };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };

export const fixtures = [
  {
    name: "B264 a sale in a store is a physical store one, with no page",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "off-1",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { order_id: "S-1", value: 80, currency: "USD" },
      context: { offline: "store", ip: "203.0.113.9", page: { url: "https://shop.example/" } },
    },
    expected: {
      event_name: "Purchase",
      event_time: 1796119200,
      event_id: "off-1",
      action_source: "physical_store",
      user_data: { client_ip_address: "203.0.113.9" },
      custom_data: { value: 80, currency: "USD", order_id: "S-1" },
    },
  },
  {
    name: "B41 a purchase carries the event id, unhashed fbp and fbc, hashed email and phone, and the visitor's ip and user agent",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      userId: "u1",
      ...at,
      properties: {
        order_id: "o-1",
        revenue: 59.5,
        currency: "usd",
        products: [
          { product_id: "sku-1", price: 20, quantity: 2 },
          { product_id: "sku-2", price: 19.5 },
        ],
      },
      context: {
        ...web,
        page: { url: "https://shop.example/thanks" },
        traits: { email: "  Ann@Shop.Example ", phone: "(415) 555-0123" },
        cookies: { _fbp: "fb.1.1764583200000.1234567890", _fbc: "fb.1.1764583100000.AbCdEf" },
      },
    },
    country: "US",
    expected: {
      event_name: "Purchase",
      event_time: 1796119200,
      event_id: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      action_source: "website",
      event_source_url: "https://shop.example/thanks",
      user_data: {
        em: H.ann,
        ph: H.usPhone,
        external_id: H.u1,
        ...visitor,
        fbp: "fb.1.1764583200000.1234567890",
        fbc: "fb.1.1764583100000.AbCdEf",
      },
      custom_data: {
        value: 59.5,
        currency: "USD",
        order_id: "o-1",
        content_type: "product",
        content_ids: ["sku-1", "sku-2"],
        contents: [
          { id: "sku-1", quantity: 2, item_price: 20 },
          { id: "sku-2", quantity: 1, item_price: 19.5 },
        ],
        num_items: 3,
      },
    },
  },
  {
    name: "B47 with an fbclid and no _fbc cookie, fbc is made from the fbclid and when it was first seen, and no fbp is made up",
    settings: s,
    event: {
      type: "track",
      event: "Lead Created",
      messageId: "m-2",
      anonymousId: "a1",
      ...at,
      context: { ...web, clickIds: { fbclid: "IwAR0_x-Y" }, clickSeen: { fbclid: 1764500000123 } },
    },
    expected: {
      event_name: "Lead",
      event_time: 1796119200,
      event_id: "m-2",
      action_source: "website",
      event_source_url: "https://shop.example/p/1",
      user_data: { ...visitor, fbc: "fb.1.1764500000123.IwAR0_x-Y" },
    },
  },
  {
    name: "B47 an ad clicked after the one its cookie is of takes its place, and a name and address go as Meta reads them",
    settings: s,
    event: {
      type: "track",
      event: "Lead Created",
      messageId: "m-7",
      ...at,
      context: {
        ...web,
        cookies: { _fbc: "fb.1.1764400000000.OLD" },
        clickIds: { fbclid: "NEW" },
        clickSeen: { fbclid: 1764500000123 },
        traits: {
          firstName: "Mary-Jane ",
          lastName: "O'Brien",
          address: { city: "San Francisco", state: "CA", postalCode: "94103-1234", country: "US" },
        },
      },
    },
    country: "US",
    expected: {
      event_name: "Lead",
      event_time: 1796119200,
      event_id: "m-7",
      action_source: "website",
      event_source_url: "https://shop.example/p/1",
      user_data: {
        ...visitor,
        fbc: "fb.1.1764500000123.NEW",
        fn: sha("maryjane"),
        ln: sha("obrien"),
        ct: sha("sanfrancisco"),
        st: sha("ca"),
        zp: sha("94103"),
        country: sha("us"),
      },
    },
  },
  {
    name: "B128 a standard event with no mapping goes as Meta's standard event, with value, currency and item ids",
    settings: s,
    event: {
      type: "track",
      event: "Product Added",
      messageId: "m-3",
      anonymousId: "a1",
      ...at,
      properties: { product_id: "sku-9", price: 12, quantity: 3, currency: "EUR" },
      context: web,
    },
    expected: {
      event_name: "AddToCart",
      event_time: 1796119200,
      event_id: "m-3",
      action_source: "website",
      event_source_url: "https://shop.example/p/1",
      user_data: visitor,
      custom_data: {
        value: 36,
        currency: "EUR",
        content_type: "product",
        content_ids: ["sku-9"],
        contents: [{ id: "sku-9", quantity: 3, item_price: 12 }],
        num_items: 3,
      },
    },
  },
  {
    name: "B45 a phone with no country of its own uses the source default",
    settings: s,
    event: {
      type: "track",
      event: "Signed Up",
      messageId: "m-4",
      ...at,
      traits: { phone: "07700 900123" },
      context: { ip: "203.0.113.9" },
    },
    country: "GB",
    expected: {
      event_name: "CompleteRegistration",
      event_time: 1796119200,
      event_id: "m-4",
      action_source: "other",
      user_data: { ph: H.gbPhone, client_ip_address: "203.0.113.9" },
    },
  },
  {
    name: "B56 a page view under Global Privacy Control goes as Limited Data Use",
    settings: s,
    event: {
      type: "page",
      messageId: "m-5",
      anonymousId: "a1",
      ...at,
      context: { ...web, consent: { purposes: ["marketing"], signals: { gpc: true } } },
    },
    expected: {
      event_name: "PageView",
      event_time: 1796119200,
      event_id: "m-5",
      action_source: "website",
      event_source_url: "https://shop.example/p/1",
      user_data: visitor,
      data_processing_options: ["LDU"],
      data_processing_options_country: 0,
      data_processing_options_state: 0,
    },
  },
  {
    name: "identify has nothing to send",
    settings: s,
    event: { type: "identify", messageId: "m-6", userId: "u1", traits: { email: "ann@shop.example" } },
    expected: null,
  },
];
