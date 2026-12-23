import { z } from "zod";
import { defineSource, type AdCost, type Cost, type CostInput } from "@olanva/plugin-kit";
import { accessToken } from "./google/token.js";

// What Google ads cost, a campaign a day, from the Google Ads API. A service account added as a user
// of the ad account reads it. Google stopped using developer tokens in September 2026.
const API = "https://googleads.googleapis.com/v26";
const SCOPE = "https://www.googleapis.com/auth/adwords";
const id = z
  .string()
  .trim()
  .transform((v) => v.replace(/-/g, ""))
  .pipe(z.string().regex(/^\d{10}$/, "ten digits, such as 123-456-7890"));
const settings = z.object({
  customerId: id.meta({ title: "Google Ads account", description: "Top right in Google Ads, such as 123-456-7890." }),
  managerId: id.optional().meta({
    title: "Manager account",
    description: "Only when the service account was added to a manager account instead.",
  }),
});
type Batch = {
  results?: {
    campaign?: { id?: string | number; name?: string; advertisingChannelType?: string };
    adGroup?: { id?: string | number; name?: string };
    adGroupAd?: {
      ad?: { id?: string | number; name?: string; responsiveSearchAd?: { headlines?: { text?: string }[] } };
    };
    customer?: { currencyCode?: string };
    segments?: { date?: string };
    metrics?: { costMicros?: string | number; clicks?: string | number; impressions?: string | number };
  }[];
  error?: unknown;
};
// Ads people see beside or before something else. The rest answer a search.
const SEEN = new Set(["DISPLAY", "VIDEO", "DEMAND_GEN", "DISCOVERY"]);

function refusal(body: unknown, status: number): string {
  const e = (
    (Array.isArray(body) ? body[0] : body) as
      | {
          error?: {
            message?: string;
            details?: { errors?: { errorCode?: Record<string, string>; message?: string }[] }[];
          };
        }
      | undefined
  )?.error;
  const first = e?.details?.flatMap((d) => d.errors ?? [])[0];
  const code = Object.values(first?.errorCode ?? {})[0] ?? "";
  const said = first?.message ?? e?.message ?? `HTTP ${status}`;
  if (/NOT_APPROVED|SERVICE_DISABLED/.test(code) || /has not been used in project|is disabled/.test(said))
    return `Turn on the Google Ads API in the key's Google Cloud project, and ask for Explorer access on its overview page. Google says: ${said}`;
  if (status === 403 || status === 401)
    return `The service account can't read this ad account. Add its email as a user in Google Ads, under Admin, Access and security. Google says: ${said}`;
  if (status === 429) return "Google asked to slow down. The next read tries again";
  return `Google answered: ${said}`;
}

type Found = NonNullable<Batch["results"]>[number];
async function ask(
  { settings: s, secrets, now, fetch }: CostInput<z.infer<typeof settings>>,
  query: string,
): Promise<(Found & { day: string; currency: string })[]> {
  const token = await accessToken(secrets["serviceAccountKey"] ?? "", SCOPE, fetch, now);
  const res = await fetch(`${API}/customers/${s.customerId}/googleAds:searchStream`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(s.managerId && { "login-customer-id": s.managerId }),
    },
    body: JSON.stringify({ query }),
  });
  const body = (await res.json().catch(() => undefined)) as Batch[] | undefined;
  if (!res.ok || !Array.isArray(body)) throw new Error(refusal(body, res.status));
  return body
    .flatMap((x) => x.results ?? [])
    .flatMap((r) =>
      r.segments?.date && r.customer?.currencyCode
        ? [{ ...r, day: r.segments.date, currency: r.customer.currencyCode }]
        : [],
    );
}
const METRICS = "customer.currency_code, segments.date, metrics.cost_micros, metrics.clicks, metrics.impressions";
const during = ({ from, to }: { from: string; to: string }) =>
  `segments.date BETWEEN '${from}' AND '${to}' AND metrics.cost_micros > 0`;
const numbers = (r: Found) => ({
  spend: Number(r.metrics?.costMicros ?? 0) / 1_000_000,
  clicks: Number(r.metrics?.clicks ?? 0),
  impressions: Number(r.metrics?.impressions ?? 0),
});

// Not verified against a live ad account. Built from the docs read 2026-12-22.
export const googleSpend = defineSource({
  name: "google-ads-spend",
  title: "Google Ads spend",
  kind: "costs",
  platform: "google",
  settings,
  secrets: ["serviceAccountKey"],
  guide: [
    "In Google Cloud, turn on the Google Ads API and ask for Explorer access on its overview page. It's free, and you need no developer token.",
    "Make a service account there and download a JSON key for it. The one you use for Google Ads conversions works too.",
    "In Google Ads, open Admin, then Access and security, and add the service account's email as a user. Read only is enough.",
    "Paste the whole JSON key here, with your account number from the top right.",
  ],
  async costs(input) {
    const found = await ask(
      input,
      `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, ${METRICS} FROM campaign WHERE ${during(input)}`,
    );
    return found.flatMap((r): Cost[] =>
      r.campaign?.id
        ? [
            {
              day: r.day,
              campaignId: String(r.campaign.id),
              campaign: r.campaign.name ?? String(r.campaign.id),
              channel: SEEN.has(r.campaign.advertisingChannelType ?? "") ? "Display ads" : "Paid search",
              currency: r.currency,
              ...numbers(r),
            },
          ]
        : [],
    );
  },
  // Performance Max has no ads to tell apart, so its cost stays with the campaign. A search ad seldom has a
  // name, so it goes by its first headline, as it does in Google Ads. Removed ones cost money too.
  async adCosts(input) {
    const found = await ask(
      input,
      `SELECT campaign.id, ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.responsive_search_ad.headlines, ${METRICS} FROM ad_group_ad WHERE ${during(input)} AND ad_group_ad.status IN ('ENABLED', 'PAUSED', 'REMOVED')`,
    );
    return found.flatMap((r): AdCost[] => {
      const ad = r.adGroupAd?.ad;
      if (!ad?.id || !r.campaign?.id) return [];
      return [
        {
          day: r.day,
          campaignId: String(r.campaign.id),
          groupId: String(r.adGroup?.id ?? ""),
          group: r.adGroup?.name ?? "",
          adId: String(ad.id),
          ad: ad.name || ad.responsiveSearchAd?.headlines?.[0]?.text || `Ad ${ad.id}`,
          currency: r.currency,
          ...numbers(r),
        },
      ];
    });
  },
});
