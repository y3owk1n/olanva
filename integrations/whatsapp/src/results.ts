import { z } from "zod";
import { defineDestination, resultFromResponse, type Issue, type Result, type RoutedEvent } from "@olanva/plugin-kit";
import { commerce } from "@olanva/plugin-kit/standard";

// How a chat an ad opened went, by Meta's Conversions API for Business Messaging
// (developers.facebook.com/docs/marketing-api/conversions-api/business-messaging, read 2026-12-23). Not
// verified against a live account.
const GRAPH = "https://graph.facebook.com/v27.0";
// Graph's codes for busy or throttled, which come as HTTP 400.
const TEMPORARY = new Set([1, 2, 4, 17, 341, 368]);
const NAMES: Record<string, string> = {
  "Lead Created": "LeadSubmitted",
  "Lead Qualified": "QualifiedLead",
  "Deal Won": "Purchase",
  "Order Completed": "Purchase",
  "Checkout Started": "InitiateCheckout",
  "Product Added": "AddToCart",
  "Product Viewed": "ViewContent",
};
type Settings = { datasetId: string; accountId: string; accessToken: string };
type Sent = {
  event_name: string;
  event_time: number;
  action_source: "business_messaging";
  messaging_channel: "whatsapp";
  user_data: Record<string, unknown>;
  custom_data?: Record<string, unknown>;
};

const settings: z.ZodType<Settings> = z.object({
  datasetId: z
    .string()
    .trim()
    .regex(/^\d{5,20}$/, "the dataset id, digits only")
    .meta({
      title: "Dataset id",
      description: "In Events Manager, the dataset linked to your WhatsApp account. Digits only.",
    }),
  accountId: z
    .string()
    .trim()
    .regex(/^\d{5,20}$/, "the account id, digits only")
    .meta({
      title: "WhatsApp Business account id",
      description: "In WhatsApp Manager, under Account settings. Digits only.",
    }),
  accessToken: z.string().trim().min(20).meta({
    title: "Access token",
    description: "A system user's token with whatsapp_business_management and whatsapp_business_manage_events.",
  }),
});

const click = (e: RoutedEvent) =>
  (e["context"] as { clickIds?: Record<string, unknown> } | undefined)?.clickIds?.["ctwa_clid"];

// An order a shop or a payment app told of. Meta takes those as the website's.
const fromShop = (e: RoutedEvent) => {
  const app = (e["context"] as { connector?: { name?: string; crm?: boolean } } | undefined)?.connector;
  return ["shopify", "woocommerce", "stripe"].includes(app?.name ?? "");
};

function map(e: RoutedEvent, s: Settings): Sent | null {
  const name = e.type === "track" ? NAMES[String(e.event)] : undefined;
  const clid = click(e);
  if (!name || typeof clid !== "string") return null;
  const at = Date.parse(String(e["timestamp"] ?? e["receivedAt"] ?? ""));
  const c = commerce((e["properties"] ?? {}) as Record<string, unknown>);
  const custom_data = { ...(c.value !== undefined && c.currency && { value: c.value, currency: c.currency }) };
  return {
    event_name: name,
    event_time: Math.floor((Number.isNaN(at) ? Date.now() : at) / 1000),
    action_source: "business_messaging",
    messaging_channel: "whatsapp",
    user_data: { whatsapp_business_account_id: s.accountId, ctwa_clid: clid },
    ...(Object.keys(custom_data).length && { custom_data }),
  };
}

export const whatsappResults = defineDestination<Settings>({
  name: "whatsapp-results",
  title: "WhatsApp ad results",
  category: "ads",
  purchase: { event: "Purchase", names: NAMES },
  settings,
  secrets: ["accessToken"],
  defaultPath: "server",
  purposes: ["marketing"],
  skip: (e) =>
    fromShop(e)
      ? "Meta wants only what happened in the chat here, and this was bought in a shop"
      : typeof click(e) !== "string"
        ? "it isn't about someone who came by an ad that opens WhatsApp"
        : e.type === "track" && !NAMES[String(e.event)]
          ? `Meta has no name for ${String(e.event)} in a chat`
          : undefined,
  map,
  // The ad's click is kept with the person, so a sale weeks later still names it.
  match: { clickIds: ["ctwa_clid"], cookies: [], profile: { clickWindowMs: 90 * 86_400_000, ids: [] } },
  guide: [
    "This tells Meta which chats from ads that open WhatsApp became good leads or sales. It works with WhatsApp Business connected under Sources.",
    "In Events Manager, find the dataset linked to your WhatsApp account, or link one, and copy its id.",
    "In Meta Business settings, make a system user's token with whatsapp_business_management and whatsapp_business_manage_events.",
  ],
  validate(payload) {
    const p = payload as Sent;
    const issues: Issue[] = [];
    if (p.event_name === "Purchase" && (p.custom_data?.["value"] === undefined || !p.custom_data?.["currency"]))
      issues.push({ field: "custom_data.value", message: "a sale needs a value and a currency" });
    return issues;
  },
  // Meta states no limit for these. Seven days is its limit for the website's.
  maxEventAgeMs: 7 * 86_400_000,
  sentLabel: "received by Meta",
  errors: [
    {
      match: /access token|OAuthException|session has expired/i,
      field: "accessToken",
      fix: "Make a new system user token with whatsapp_business_manage_events, and paste it here.",
    },
    {
      match: /does not exist|unsupported post request/i,
      field: "datasetId",
      fix: "Check the dataset id in Events Manager, and that this token may use it.",
    },
  ],
  server: {
    batchSize: 100,
    async send(payloads, s, ctx) {
      let r: Result;
      try {
        const res = await ctx.fetch(
          `${GRAPH}/${s.datasetId}/events?access_token=${encodeURIComponent(s.accessToken)}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ data: payloads }),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          },
        );
        r = await resultFromResponse(res, ctx.now);
        const code = r.ok ? undefined : (r.error.body as { error?: { code?: number } } | undefined)?.error?.code;
        if (!r.ok && code !== undefined && TEMPORARY.has(code)) r = { ...r, retryable: true };
      } catch (err) {
        r = { ok: false, retryable: true, error: { message: `could not reach Meta: ${String(err)}` } };
      }
      return payloads.map(() => r);
    },
  },
});

const s = { datasetId: "1234567890", accountId: "102290129340398", accessToken: "EAAB".padEnd(30, "x") };
const at = { timestamp: "2026-12-01T10:00:00.000Z" };
export const fixtures = [
  {
    name: "B355 a sale to someone an ad brought to WhatsApp is told with that ad's click",
    settings: s,
    event: {
      type: "track",
      event: "Deal Won",
      messageId: "w-1",
      ...at,
      properties: { value: 480, currency: "MYR" },
      context: { clickIds: { ctwa_clid: "ARAk" } },
    },
    expected: {
      event_name: "Purchase",
      event_time: 1796119200,
      action_source: "business_messaging",
      messaging_channel: "whatsapp",
      user_data: { whatsapp_business_account_id: "102290129340398", ctwa_clid: "ARAk" },
      custom_data: { value: 480, currency: "MYR" },
    },
  },
  {
    name: "a lead from the site is no chat of an ad's",
    settings: s,
    event: { type: "track", event: "Lead Created", messageId: "w-2", ...at },
    expected: null,
  },
];
