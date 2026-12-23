import { z } from "zod";
import { commerce, contact } from "@olanva/plugin-kit/standard";
import {
  defineDestination,
  dropBlamed,
  resultFromResponse,
  type Issue,
  type Result,
  type RoutedEvent,
  type SendContext,
} from "@olanva/plugin-kit";

// Field names from LinkedIn's Conversions API docs on learn.microsoft.com, read 2026-12-21
// (updated 2026-11-16). Not verified against a live ad account.
const ENDPOINT = "https://api.linkedin.com/rest/conversionEvents";
const VERSION = "202611";

export type LinkedInSettings = { accessToken: string; conversions: Record<string, string> };

// ids: LinkedIn's userIds by idType. The send step turns them into its list of { idType, idValue },
// so the hashing step can find each by path.
export type LinkedInEvent = {
  conversion: string;
  conversionHappenedAt: number;
  eventId: string;
  conversionValue?: { currencyCode: string; amount: string };
  user: {
    ids: Partial<
      Record<
        "SHA256_EMAIL" | "SHA256_PHONE" | "LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID" | "PLAINTEXT_IP_ADDRESS",
        string
      >
    >;
    userInfo?: {
      hashedFirstName?: string;
      hashedLastName?: string;
      companyName?: string;
      title?: string;
      countryCode?: string;
    };
  };
};

const settings: z.ZodType<LinkedInSettings> = z.object({
  accessToken: z.string().min(20).meta({
    title: "Access token",
    description:
      "A token with the rw_conversions scope, from a LinkedIn app with Conversions API access. It lasts 60 days.",
  }),
  conversions: z
    .record(z.string().min(1).max(200), z.string().regex(/^\d{1,20}$/, "the conversion rule id, digits only"))
    .refine((r) => Object.keys(r).length > 0, "at least one event and its rule id")
    .meta({
      title: "Conversion rules",
      description: "One line per event, its name then the rule id.",
      examples: [{ "Order Completed": "104012", "Lead Created": "104013" }],
    }),
});

const rule = (s: LinkedInSettings, e: RoutedEvent) => (e.type === "track" ? s.conversions[String(e.event)] : undefined);

export function mapLinkedIn(e: RoutedEvent, s: LinkedInSettings): LinkedInEvent | null {
  const id = rule(s, e);
  if (!id) return null;
  const ev = e as Record<string, any>;
  const ctx = (ev["context"] ?? {}) as Record<string, any>;
  const who = contact(ev);
  const c = commerce(ev["properties"] ?? {});
  const at = Date.parse(String(ev["timestamp"] ?? ev["receivedAt"] ?? ""));
  const ip = typeof ctx["ip"] === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(ctx["ip"]) ? ctx["ip"] : undefined;
  const country = ctx["traits"]?.["address"]?.["country"] ?? ev["traits"]?.["address"]?.["country"];
  const company = ev["traits"]?.["company"]?.["name"] ?? ev["traits"]?.["company"] ?? ctx["traits"]?.["company"];
  // Since version 202609 LinkedIn refuses the rest of these without a first and last name.
  const userInfo = who.firstName &&
    who.lastName && {
      hashedFirstName: who.firstName,
      hashedLastName: who.lastName,
      ...(typeof company === "string" && company && { companyName: company }),
      ...(typeof ev["traits"]?.["title"] === "string" && { title: ev["traits"]["title"] }),
      ...(typeof country === "string" && /^[a-z]{2}$/i.test(country) && { countryCode: country.toUpperCase() }),
    };
  return {
    conversion: `urn:lla:llaPartnerConversion:${id}`,
    conversionHappenedAt: Number.isNaN(at) ? Date.now() : at,
    eventId: e.messageId,
    ...(c.value !== undefined &&
      c.currency && { conversionValue: { currencyCode: c.currency, amount: String(c.value) } }),
    user: {
      ids: {
        ...(who.email && { SHA256_EMAIL: who.email }),
        ...(who.phone && { SHA256_PHONE: who.phone }),
        ...(ctx["clickIds"]?.["li_fat_id"] && { LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID: ctx["clickIds"]["li_fat_id"] }),
        ...(ip && { PLAINTEXT_IP_ADDRESS: ip }),
      },
      ...(userInfo && { userInfo }),
    },
  };
}

// The event as LinkedIn takes it: userIds as a list, always present, empty when only userInfo identifies.
export const wire = (p: LinkedInEvent) => ({
  ...p,
  // A name with no letters in it was dropped as it was hashed.
  user: {
    ...p.user,
    userInfo: p.user.userInfo?.hashedFirstName && p.user.userInfo.hashedLastName ? p.user.userInfo : undefined,
    userIds: Object.entries(p.user.ids).map(([idType, idValue]) => ({ idType, idValue })),
    ids: undefined,
  },
});

async function post(events: LinkedInEvent[], s: LinkedInSettings, ctx: SendContext): Promise<Result> {
  try {
    const res = await ctx.fetch(ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${s.accessToken}`,
        "content-type": "application/json",
        "linkedin-version": VERSION,
        "x-restli-protocol-version": "2.0.0",
        "x-restli-method": "BATCH_CREATE",
      },
      body: JSON.stringify({ elements: events.map(wire) }),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    return await resultFromResponse(res, ctx.now);
  } catch (err) {
    return { ok: false, retryable: true, error: { message: `could not reach LinkedIn: ${String(err)}` } };
  }
}

// The events a refused batch names, in any of the three ways LinkedIn's message does.
const blamed = (r: Result) => {
  if (r.ok || r.retryable) return new Set<number>();
  const said = `${r.error.message} ${JSON.stringify(r.error.body ?? "")}`;
  return new Set(
    [...said.matchAll(/(?:batchIndex\D{0,5}|\bindex:\s*)(\d+)|\bindices\s*\[([\d,\s]+)\]/gi)].flatMap((m) =>
      (m[1] ?? m[2]!).split(",").map(Number),
    ),
  );
};

// Not verified against a live LinkedIn ad account. Built from the docs read 2026-12-21.
export const linkedin = defineDestination<LinkedInSettings>({
  name: "linkedin",
  title: "LinkedIn",
  category: "ads",
  settings,
  secrets: ["accessToken"],
  secretDays: 60,
  defaultPath: "server",
  purposes: ["marketing"],
  skip: (e, s) =>
    e.type !== "track"
      ? "LinkedIn takes conversions only, not page views or identifies"
      : rule(s, e)
        ? undefined
        : `no LinkedIn conversion rule is set for ${String(e.event)}`,
  map: mapLinkedIn,
  hashed: [
    { path: "user.ids.SHA256_EMAIL", kind: "email" },
    { path: "user.ids.SHA256_PHONE", kind: "phone_digits" },
    { path: "user.userInfo.hashedFirstName", kind: "name_bare" },
    { path: "user.userInfo.hashedLastName", kind: "name_bare" },
  ],
  // A CRM's event borrows the person's email and phone and a click from the 90 days LinkedIn accepts.
  match: { clickIds: ["li_fat_id"], cookies: [], profile: { clickWindowMs: 90 * 86_400_000, ids: ["email", "phone"] } },
  guide: [
    "In Campaign Manager, open Analyze, then Conversion tracking, and create a conversion with Conversions API as its method. Its id is the number after /conversions/ in the address.",
    "Get an access token with the rw_conversions scope from a LinkedIn developer app that has Conversions API access.",
    "Paste the token here, then list each event with its conversion id. LinkedIn has no test mode, so check a conversion arrives in Campaign Manager.",
  ],
  validate(payload) {
    const p = payload as LinkedInEvent;
    const issues: Issue[] = [];
    const named = p.user.userInfo?.hashedFirstName && p.user.userInfo.hashedLastName;
    if (Object.keys(p.user.ids).length === 0 && !named)
      issues.push({
        field: "user.userIds",
        message: "an email, phone, LinkedIn click or first and last name to match the person",
      });
    if (p.conversionValue && !/^-?\d+(\.\d+)?$/.test(p.conversionValue.amount))
      issues.push({ field: "conversionValue.amount", message: "a decimal number" });
    return issues;
  },
  maxEventAgeMs: 90 * 86_400_000,
  sentLabel: "accepted by LinkedIn",
  errors: [
    {
      match: /token|EMPTY_ACCESS_TOKEN|401/i,
      field: "accessToken",
      fix: "LinkedIn tokens last 60 days. Make a new one with the rw_conversions scope and paste it here.",
    },
    {
      match: /USER_NOT_AUTHORIZED|403/i,
      field: "accessToken",
      fix: "The person who made the token needs a role other than viewer on the ad account.",
    },
    {
      match: /llaPartnerConversion|conversion/i,
      field: "conversions",
      fix: "Check each conversion rule id in Campaign Manager, and that its method is Conversions API.",
    },
  ],
  server: {
    // LinkedIn takes up to 5,000 and asks for smaller batches when in doubt.
    batchSize: 500,
    // LinkedIn refuses a whole batch for one bad event and names its batchIndex. That event goes
    // dead and the rest go again.
    send: (payloads, s, ctx) => dropBlamed(payloads, (batch) => post(batch as LinkedInEvent[], s, ctx), blamed),
  },
});

const at = { timestamp: "2026-12-01T10:00:00.000Z" };
const s = { accessToken: "AQ".padEnd(40, "x"), conversions: { "Order Completed": "104012", "Lead Created": "104013" } };

export const fixtures = [
  {
    name: "B217 an order goes to its rule with the value as a string, li_fat_id and hashed email, phone and names",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      userId: "u1",
      ...at,
      traits: {
        email: " Ann@Shop.Example",
        phone: "(650) 555-1212",
        firstName: "Ann-Marie",
        lastName: "Lee",
        address: { country: "us" },
      },
      properties: { order_id: "o-1", revenue: 100.05, currency: "usd" },
      context: { ip: "203.0.113.9", clickIds: { li_fat_id: "abc-123" } },
    },
    expected: {
      conversion: "urn:lla:llaPartnerConversion:104012",
      conversionHappenedAt: 1796119200000,
      eventId: "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d",
      conversionValue: { currencyCode: "USD", amount: "100.05" },
      user: {
        ids: {
          SHA256_EMAIL: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5",
          SHA256_PHONE: "e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176",
          LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID: "abc-123",
          PLAINTEXT_IP_ADDRESS: "203.0.113.9",
        },
        userInfo: {
          hashedFirstName: "2322d03565a46ece1e31e5ef0d5f79f5a0ee0dc96ff666e52948e52e0298850e",
          hashedLastName: "1508b697895abf03d55c3841f59236ab92c9ba6ba89795c8337fcf392fdee8b4",
          countryCode: "US",
        },
      },
    },
    country: "US",
  },
  {
    name: "B217 a company with no name beside it is left out, as LinkedIn refuses it",
    settings: s,
    event: {
      type: "track",
      event: "Lead Created",
      messageId: "m-3",
      ...at,
      traits: { email: "ann@shop.example", company: "Acme", address: { country: "US" } },
    },
    expected: {
      conversion: "urn:lla:llaPartnerConversion:104013",
      conversionHappenedAt: 1796119200000,
      eventId: "m-3",
      user: { ids: { SHA256_EMAIL: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5" } },
    },
  },
  {
    name: "B217 an event with no rule is skipped",
    settings: s,
    event: { type: "track", event: "Product Viewed", messageId: "m-2", anonymousId: "a1", ...at },
    expected: null,
  },
];
