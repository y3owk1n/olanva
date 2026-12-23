import { z } from "zod";
import { accessToken, parseKey } from "../google/token.js";
import {
  defineDestination,
  dropBlamed,
  retryAfter,
  type Issue,
  type Result,
  type SendContext,
} from "@olanva/plugin-kit";
import { isOffline, mapGoogleAds, type DmEvent, type GoogleAdsSettings } from "./map.js";

const INGEST = "https://datamanager.googleapis.com/v1/events:ingest";
const STATUS = "https://datamanager.googleapis.com/v1/requestStatus:retrieve";
const SCOPE = "https://www.googleapis.com/auth/datamanager";
// Data Manager's statuses that a later try can pass (devguides/concepts/understand-errors).
const TEMPORARY = new Set(["UNAVAILABLE", "INTERNAL", "DEADLINE_EXCEEDED", "UNKNOWN", "ABORTED", "RESOURCE_EXHAUSTED"]);

const account = z
  .string()
  .regex(/^\d{3}-?\d{3}-?\d{4}$/, "the 10 digit account id, as 123-456-7890")
  .transform((v) => v.replace(/-/g, ""));

const settings: z.ZodType<GoogleAdsSettings> = z.object({
  conversionId: z
    .string()
    .regex(/^AW-\d{6,15}$/, "the conversion id, starting with AW-")
    .meta({
      title: "Conversion id",
      description: "In Google Ads, Goals, Conversions, your action, Tag setup: the AW- part of send_to.",
    }),
  conversionLabel: z
    .string()
    .regex(/^[\w-]{4,64}$/, "the conversion label, after the / in send_to")
    .meta({ title: "Conversion label", description: "The part of send_to after the slash." }),
  customerId: account.meta({
    title: "Google Ads account",
    description: "The account id shown top right in Google Ads, as 123-456-7890.",
  }),
  loginCustomerId: account
    .optional()
    .meta({ title: "Manager account", description: "Only when access comes through a manager account." }),
  conversionActionId: z
    .string()
    .regex(/^\d{4,20}$/, "the conversion action id, digits only")
    .meta({ title: "Conversion action id", description: "In the action's address in Google Ads, the ctId value." }),
  offlineActionId: z
    .string()
    .regex(/^\d{4,20}$/, "the conversion action id, digits only")
    .optional()
    .meta({
      title: "Conversion action for sales off your site",
      description:
        "Optional, for sales in a store, by phone or from a CRM. Google takes these only under an action whose source is Website (Import from clicks). Its ctId value.",
    }),
  serviceAccountKey: z
    .string()
    .refine((v) => parseKey(v) !== undefined, "a Google service account JSON key file")
    .meta({
      title: "Service account key",
      description:
        "A JSON key of a Google Cloud service account with the Data Manager API on, added as a user of the Google Ads account.",
    }),
});

// Not verified against a live Google Ads account. Built from the docs read 2026-12-21 (prd/research.md).
export const googleAds = defineDestination<GoogleAdsSettings>({
  name: "google-ads",
  title: "Google Ads",
  category: "ads",
  // Every mapped event is a conversion. The purchase is the standard one unless renamed.
  purchase: { event: "Order Completed", names: {} },
  onlyNamed: true,
  settings,
  secrets: ["serviceAccountKey"],
  defaultPath: "server",
  purposes: ["marketing"],
  skip: (e, s) =>
    e.type === "track" && isOffline(e) && !s.offlineActionId
      ? "Google takes sales made off your site once a conversion action for them is added here"
      : undefined,
  map: mapGoogleAds,
  hashed: [
    { path: "userData.userIdentifiers.0.emailAddress", kind: "email_google_dm" },
    { path: "userData.userIdentifiers.0.phoneNumber", kind: "phone" },
    { path: "userData.userIdentifiers.1.phoneNumber", kind: "phone" },
  ],
  // A CRM's conversion borrows the person's last click inside Google's 90 day window, and their
  // email and phone for enhanced conversions (B185).
  match: {
    clickIds: ["gclid", "gbraid", "wbraid"],
    cookies: ["_gcl_aw"],
    profile: { clickWindowMs: 90 * 86_400_000, ids: ["email", "phone"] },
  },
  testMode: "validate_only",
  guide: [
    "In Google Ads, open Goals, then Conversions, and pick the action. Under Tag setup, send_to reads AW-<conversion id>/<label>.",
    "The action's address in your browser shows ctId=<conversion action id>. Your account id is top right, as 123-456-7890.",
    "For sales in a store, by phone or from a CRM, make a second action: New conversion action, Import, then track conversions from clicks. Its ctId goes in the setting for sales off your site.",
    "Whoever installed Olanva makes a Google Cloud service account with the Data Manager API turned on, and downloads a JSON key for it.",
    "Add the service account's email as a user of the Google Ads account, then paste the whole JSON key here.",
  ],
  // Signs in with the key. Access to the account itself shows on the first test send.
  async check(s, ctx) {
    try {
      await accessToken(s.serviceAccountKey, SCOPE, ctx.fetch, ctx.now());
      return {
        ok: true,
        message: `Signed in as ${parseKey(s.serviceAccountKey)!.client_email}. Send a test to check its access to the Google Ads account.`,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err), field: "serviceAccountKey" };
    }
  },
  validate(payload) {
    const p = payload as DmEvent;
    const issues: Issue[] = [];
    if (!p.adIdentifiers && !userIds(p).length)
      issues.push({
        field: "adIdentifiers",
        message: "nothing to match the conversion to: no click id, email or phone",
      });
    if (p.conversionValue !== undefined && !p.currency)
      issues.push({ field: "currency", message: "a value needs its currency" });
    return issues;
  },
  // Google Ads takes conversions up to 90 days after the click. Not stated for Data Manager.
  maxEventAgeMs: 90 * 86_400_000,
  sentLabel: "received by Google Ads",
  errors: [
    {
      match: /service account|invalid_grant|UNAUTHENTICATED/i,
      field: "serviceAccountKey",
      fix: "Download a new JSON key for the service account in Google Cloud, under IAM, Service accounts, Keys.",
    },
    {
      match: /PERMISSION_DENIED|caller does not have permission/i,
      field: "customerId",
      fix: "Add the service account's email as a user of the Google Ads account, and turn on the Data Manager API in its Google Cloud project.",
    },
    {
      match: /productDestinationId|conversion action/i,
      field: "conversionActionId",
      fix: "Check the conversion action id, the ctId in the action's address in Google Ads.",
    },
  ],
  browser: true,
  // Google's tag reads the click from the page an ad opens, and no other.
  everyPage: true,
  csp: () => ({
    "script-src": ["www.googletagmanager.com", "www.googleadservices.com", "www.google.com"],
    "img-src": [
      "www.googletagmanager.com",
      "www.googleadservices.com",
      "googleads.g.doubleclick.net",
      "pagead2.googlesyndication.com",
      "www.google.com",
    ],
    "connect-src": [
      "www.googletagmanager.com",
      "www.googleadservices.com",
      "googleads.g.doubleclick.net",
      "pagead2.googlesyndication.com",
      "ad.doubleclick.net",
      "www.google.com",
    ],
  }),
  server: {
    batchSize: 2000,
    // One bad event fails the whole request, and Google names each. A sale off the site goes under its own action.
    async send(payloads, s, ctx) {
      const out: Result[] = new Array(payloads.length);
      for (const offline of [false, true]) {
        const at = (payloads as DmEvent[]).flatMap((p, i) => (!!p.offline === offline ? [i] : []));
        if (!at.length) continue;
        const action = (offline && s.offlineActionId) || s.conversionActionId;
        const batches: unknown[][] = [];
        const results = await dropBlamed(
          at.map((i) => payloads[i]),
          (batch) => (batches.push(batch), ingest(batch as DmEvent[], action, s, ctx)),
          named,
        );
        const last = batches.at(-1)!;
        // Where each was in the request Google took, which is how it names those it throws away later.
        for (const [n, i] of at.entries())
          out[i] = results[n]!.ok
            ? { ...results[n]!, response: { ...(results[n]!.response as object), at: last.indexOf(payloads[i]) } }
            : results[n]!;
      }
      return out;
    },
    // Google takes a request and decides later which of it counts (devguides/diagnostics).
    async settle(requestId, s, ctx) {
      const token = await accessToken(s.serviceAccountKey, SCOPE, ctx.fetch, ctx.now());
      const res = await ctx.fetch(`${STATUS}?requestId=${encodeURIComponent(requestId)}`, {
        headers: { authorization: `Bearer ${token}` },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
      const body = (await res.json().catch(() => ({}))) as {
        requestStatusPerDestination?: {
          requestStatus?: string;
          errorInfo?: { errorCounts?: { reason?: string; recordIndices?: number[] }[] };
        }[];
      };
      const [one] = body.requestStatusPerDestination ?? [];
      if (!res.ok || !one?.requestStatus || one.requestStatus === "PROCESSING") return undefined;
      return new Map(
        (one.errorInfo?.errorCounts ?? [])
          .filter((e) => !ALREADY.test(e.reason ?? ""))
          .flatMap((e) => (e.recordIndices ?? []).map((i) => [i, because(e.reason ?? "")] as const)),
      );
    },
  },
});

// It has the conversion, so nothing was lost.
const ALREADY = /DUPLICATE_(GCLID|TRANSACTION_ID)$/;
// Google's reasons in words, for those someone can do something about.
const REASONS: Record<string, string> = {
  EVENT_TOO_OLD: "Google says it happened too long after the click",
  DENIED_CONSENT: "Google says the person or the account's own settings refuse ads the use of their data",
  NO_CONSENT:
    "Google says the account hasn't agreed to share data with its ads services. In Google Ads, open Admin, then Data manager",
  UNKNOWN_CONSENT: "Google couldn't tell whether the person agreed",
  INVALID_GCLID: "Google couldn't read the click id",
  INVALID_GBRAID: "Google couldn't read the click id",
  INVALID_WBRAID: "Google couldn't read the click id",
  DESTINATION_ACCOUNT_ENHANCED_CONVERSIONS_TERMS_NOT_SIGNED:
    "Google needs the enhanced conversions terms accepted. In Google Ads, open Goals, then Settings",
};
const because = (reason: string) => {
  const r = reason.replace(/^PROCESSING_ERROR_REASON_/, "");
  return REASONS[r] ?? `Google threw it away: ${r.toLowerCase().replaceAll("_", " ")}`;
};

async function ingest(events: DmEvent[], action: string, s: GoogleAdsSettings, ctx: SendContext): Promise<Result> {
  try {
    const token = await accessToken(s.serviceAccountKey, SCOPE, ctx.fetch, ctx.now());
    const res = await ctx.fetch(INGEST, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        destinations: [
          {
            operatingAccount: { accountType: "GOOGLE_ADS", accountId: s.customerId },
            loginAccount: { accountType: "GOOGLE_ADS", accountId: s.loginCustomerId ?? s.customerId },
            productDestinationId: action,
          },
        ],
        events: events.map(clean),
        encoding: "HEX",
        ...(ctx.test && { validateOnly: true }),
      }),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
    return await dmResult(res, ctx.now());
  } catch (err) {
    return { ok: false, retryable: true, error: { message: err instanceof Error ? err.message : String(err) } };
  }
}

type Violation = { field?: string; reason?: string; description?: string };
const violations = (body: unknown) =>
  ((body as { error?: { details?: { fieldViolations?: Violation[] }[] } } | undefined)?.error?.details ?? []).flatMap(
    (d) => d.fieldViolations ?? [],
  ) as Violation[];
// The events a refusal names, as in events.events[1].event_timestamp.
const named = (r: Result) =>
  r.ok || r.retryable
    ? new Set<number>()
    : new Set(
        violations(r.error.body)
          .flatMap((v) => /\bevents\[(\d+)\]/.exec(v.field ?? "")?.[1] ?? [])
          .map(Number),
      );

const userIds = (p: DmEvent) => (p.userData?.userIdentifiers ?? []).filter((i) => Object.keys(i).length > 0);

// An identifier whose value could not be normalised was removed by the platform, leaving it empty.
function clean(p: DmEvent): DmEvent {
  const ids = userIds(p);
  const { userData: _, offline: __, ...rest } = p;
  return ids.length ? { ...rest, userData: { userIdentifiers: ids } } : rest;
}

async function dmResult(res: Response, now: Date): Promise<Result> {
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON, keep the text
  }
  if (res.ok) return { ok: true, response: body };
  const e = body?.error ?? {};
  const [violation] = violations(body);
  const retryable = res.status >= 500 || TEMPORARY.has(e.status);
  const after = res.status === 429 ? retryAfter(res.headers.get("retry-after"), now) : undefined;
  const message = [
    e.status,
    e.message ?? `HTTP ${res.status}`,
    violation && `${violation.field}: ${violation.description ?? violation.reason}`,
  ]
    .filter(Boolean)
    .join(": ");
  return {
    ok: false,
    retryable,
    ...(e.status === "UNAUTHENTICATED" && { signIn: true }),
    ...(after && { retryAfter: after }),
    error: { message, ...(violation?.field && { field: violation.field }), status: res.status, body },
  };
}

const key = JSON.stringify({
  client_email: "ol@project.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\\nMIIB\\n-----END PRIVATE KEY-----\\n",
});
const s = {
  conversionId: "AW-123456789",
  conversionLabel: "AbC-dEfGh",
  customerId: "123-456-7890",
  conversionActionId: "987654321",
  serviceAccountKey: key,
};

export const fixtures = [
  {
    name: "B264 a sale by phone waits for the action Google takes those under",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "off-0",
      timestamp: "2026-12-01T10:00:00.000Z",
      context: { offline: "phone", clickIds: { gclid: "Cj0KCQ" } },
    },
    expected: null,
  },
  {
    name: "B264 a sale by phone says so, with the click before it",
    settings: { ...s, offlineActionId: "1122334455" },
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "off-1",
      timestamp: "2026-12-01T10:00:00.000Z",
      properties: { order_id: "S-1", value: 80, currency: "USD" },
      context: { offline: "phone", clickIds: { gclid: "Cj0KCQ" } },
    },
    expected: {
      eventTimestamp: "2026-12-01T10:00:00.000Z",
      transactionId: "S-1",
      eventSource: "PHONE",
      conversionValue: 80,
      currency: "USD",
      adIdentifiers: { gclid: "Cj0KCQ" },
      offline: true,
    },
  },
  {
    name: "B44 a conversion carries the click ids it has and hashed user data for enhanced conversions",
    settings: s,
    event: {
      type: "track",
      event: "Order Completed",
      messageId: "m-1",
      timestamp: "2026-12-01T10:00:00.000Z",
      traits: { email: "Ann.Lee+shop@Gmail.com", phone: "(415) 555-0123" },
      properties: { order_id: "o-1", revenue: 20, currency: "usd" },
      context: {
        ip: "203.0.113.9",
        userAgent: "Mozilla/5.0",
        clickIds: { gclid: "Cj0KCQ", wbraid: "WB1", fbclid: "IwAR" },
        consent: { purposes: ["necessary", "marketing"] },
      },
    },
    country: "US",
    expected: {
      eventTimestamp: "2026-12-01T10:00:00.000Z",
      transactionId: "o-1",
      eventSource: "WEB",
      conversionValue: 20,
      currency: "USD",
      adIdentifiers: { gclid: "Cj0KCQ", wbraid: "WB1" },
      eventDeviceInfo: { ipAddress: "203.0.113.9", userAgent: "Mozilla/5.0" },
      userData: {
        userIdentifiers: [
          { emailAddress: "16e202bdcd9646af11faa3a5a3b9c07a6303e9629583246f8208e43c529087de" },
          { phoneNumber: "36a2cef4ff9bf7a1abd2a93359136b870393be4106e6c5d19b72ff564f9deca4" },
        ],
      },
      consent: { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" },
    },
  },
];
