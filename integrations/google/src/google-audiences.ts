import { z } from "zod";
import { accessToken } from "./google/token.js";
import type { Member } from "@olanva/plugin-kit";
import { body, defineAudience } from "@olanva/plugin-kit/engagement";

// Google Ads Customer Match through the Data Manager API (prd/research.md, Audience sync). Built
// from Google's docs read 2026-12-21. Not verified against a live account.
const API = "https://datamanager.googleapis.com/v1";
const SCOPE = "https://www.googleapis.com/auth/datamanager";

type Settings = {
  customerId: string;
  loginCustomerId?: string | undefined;
  termsAccepted: true;
  serviceAccountKey: string;
};
const digits = (title: string, description: string) =>
  z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^\d{10}$/, "ten digits"))
    .meta({ title, description });
const settings: z.ZodType<Settings> = z.object({
  customerId: digits(
    "Customer id",
    "The Google Ads account the lists belong to, at the top of Google Ads, such as 123-456-7890.",
  ),
  loginCustomerId: digits(
    "Manager account id",
    "Only when the service account reaches the account through a manager account.",
  ).optional(),
  termsAccepted: z.literal(true, "Accept Google's Customer Match terms for this account first").meta({
    title: "I have accepted Google's Customer Match terms",
    description:
      "Google needs them accepted with every upload. Accept them in Google Ads under Tools, Audience manager.",
  }),
  serviceAccountKey: z.string().min(20).meta({
    title: "Service account key",
    description: "The JSON key file of a service account with access to the Google Ads account.",
  }),
});

const ACCOUNT = (s: Settings) => `accountTypes/GOOGLE_ADS/accounts/${s.customerId}`;

async function call(
  path: string,
  init: RequestInit & { json?: unknown },
  s: Settings,
  fetcher: typeof fetch,
  now: Date,
): Promise<any> {
  const token = await accessToken(s.serviceAccountKey, SCOPE, fetcher, now);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  // Read by list management only. Ingestion names the manager in each destination.
  if (s.loginCustomerId) headers["login-account"] = `accountTypes/GOOGLE_ADS/accounts/${s.loginCustomerId}`;
  const res = await fetcher(`${API}/${path}`, {
    ...init,
    headers,
    ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
  });
  const b = await body(res);
  if (!res.ok) throw new Error(`Google: ${b?.error?.message ?? `HTTP ${res.status}`}`);
  return b;
}

const destinations = (list: string, s: Settings) => [
  {
    operatingAccount: { accountType: "GOOGLE_ADS", accountId: s.customerId },
    ...(s.loginCustomerId ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: s.loginCustomerId } } : {}),
    productDestinationId: list,
  },
];
// At most 10 identifiers a member.
const audienceMembers = (members: Member[]) =>
  members.map((m) => ({
    userData: {
      userIdentifiers: [
        ...(m.email ?? []).map((emailAddress) => ({ emailAddress })),
        ...(m.phone ?? []).map((phoneNumber) => ({ phoneNumber })),
      ].slice(0, 10),
    },
  }));

export const googleAudiences = defineAudience<Settings>({
  name: "google-audiences",
  title: "Google Ads Customer Match",
  settings,
  secrets: ["serviceAccountKey"],
  guide: [
    "In Google Cloud, enable the Data Manager API and make a service account with a JSON key.",
    "In Google Ads, under Admin, Access and security, add the service account's email as a user of the account.",
    "Accept the Customer Match terms in Google Ads, under Tools, Audience manager, then tick the box here.",
  ],
  async check(s, ctx) {
    await call(`${ACCOUNT(s)}/userLists?pageSize=1`, {}, s, ctx.fetch, ctx.now());
    return { ok: true, message: `Connected to the Google Ads account ${s.customerId}` };
  },
  audience: {
    mode: "delta",
    batchSize: 10_000,
    keys: [
      { type: "email", kind: "email_google_dm" },
      { type: "phone", kind: "phone" },
    ],
    async create(name, s, ctx) {
      let token: string | undefined = "";
      do {
        const page: any = await call(
          `${ACCOUNT(s)}/userLists?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`,
          {},
          s,
          ctx.fetch,
          ctx.now(),
        );
        const hit = (page?.userLists ?? []).find((l: any) => l.displayName === name);
        if (hit) return String(hit.id);
        token = page?.nextPageToken;
      } while (token);
      const made = await call(
        `${ACCOUNT(s)}/userLists`,
        {
          method: "POST",
          json: {
            displayName: name,
            description: "Synced by Olanva",
            ingestedUserListInfo: {
              uploadKeyTypes: ["CONTACT_ID"],
              contactIdInfo: { dataSourceType: "DATA_SOURCE_TYPE_FIRST_PARTY" },
            },
          },
        },
        s,
        ctx.fetch,
        ctx.now(),
      );
      return String(made.id);
    },
    // Only members who granted the destination's purposes are sent (B112), so both consents are granted.
    async add(list, members, s, ctx) {
      await call(
        "audienceMembers:ingest",
        {
          method: "POST",
          json: {
            destinations: destinations(list, s),
            audienceMembers: audienceMembers(members),
            consent: { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" },
            encoding: "HEX",
            termsOfService: { customerMatchTermsOfServiceStatus: "ACCEPTED" },
          },
        },
        s,
        ctx.fetch,
        ctx.now(),
      );
    },
    async remove(list, members, s, ctx) {
      await call(
        "audienceMembers:remove",
        {
          method: "POST",
          json: { destinations: destinations(list, s), audienceMembers: audienceMembers(members), encoding: "HEX" },
        },
        s,
        ctx.fetch,
        ctx.now(),
      );
    },
    async status(list, s, ctx) {
      const b = await call(`${ACCOUNT(s)}/userLists/${list}`, {}, s, ctx.fetch, ctx.now());
      const size = b?.sizeInfo?.searchNetworkMembersCount ?? b?.sizeInfo?.displayNetworkMembersCount;
      const rate = b?.ingestedUserListInfo?.contactIdInfo?.matchRatePercentage;
      return {
        status: b?.membershipStatus ?? "unknown",
        ...(size !== undefined ? { size: Number(size).toLocaleString("en") } : {}),
        ...(rate !== undefined ? { matchRate: `${rate}%` } : {}),
        detail: { sizeInfo: b?.sizeInfo, accountAccessStatus: b?.accountAccessStatus },
      };
    },
  },
});
