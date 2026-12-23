import { z } from "zod";
import { defineSource, type Cost } from "@olanva/plugin-kit";

// What Meta ads cost, a campaign a day, from the Insights API. Meta counts days in the ad account's
// time zone and can correct one for 28 days (marketing-api/insights/best-practices).
const GRAPH = "https://graph.facebook.com/v27.0";
const settings = z.object({
  accountId: z
    .string()
    .trim()
    .transform((v) => v.replace(/^act_/, ""))
    .pipe(z.string().regex(/^\d{5,20}$/, "the ad account id, digits only"))
    .meta({
      title: "Ad account id",
      description: "In Ads Manager, the number in the account menu at the top. Digits only.",
    }),
});
type Row = {
  campaign_id?: string;
  campaign_name?: string;
  account_currency?: string;
  date_start?: string;
  spend?: string;
  clicks?: string;
  inline_link_clicks?: string;
  impressions?: string;
};
type Answer = {
  data?: Row[];
  paging?: { cursors?: { after?: string }; next?: string };
  error?: { message?: string; code?: number };
};

function refusal(e: { message?: string; code?: number } | undefined, status: number): string {
  const said = e?.message ?? `HTTP ${status}`;
  if (e?.code === 190)
    return `Meta no longer accepts this access token. Make a new one and connect again. Meta says: ${said}`;
  if (e?.code === 10 || (e?.code !== undefined && e.code >= 200 && e.code < 300))
    return `This token can't read the ad account. Give it the ads_read permission and access to the account. Meta says: ${said}`;
  if (e?.code === 4 || e?.code === 17 || e?.code === 32 || e?.code === 80000)
    return "Meta asked to slow down. The next read tries again";
  return `Meta answered: ${said}`;
}

// Not verified against a live ad account. Built from the docs read 2026-12-22.
export const metaSpend = defineSource({
  name: "meta-ads-spend",
  title: "Meta Ads spend",
  kind: "costs",
  platform: "meta",
  settings,
  secrets: ["accessToken"],
  guide: [
    "In Meta Business settings, open Users, then System users, and add one. Give it your ad account, with permission to view performance.",
    "Choose Generate token for it, pick your app, and tick ads_read. Copy the token.",
    "In Ads Manager, copy the ad account's id from the account menu.",
  ],
  // B355: an ad's id is all a chat it opened says.
  async campaignOf(ad, { secrets, fetch }) {
    const token = secrets["accessToken"];
    if (!token || !/^\d{5,30}$/.test(ad)) return undefined;
    const res = await fetch(
      `${GRAPH}/${ad}?${new URLSearchParams({ fields: "campaign{id,name}", access_token: token })}`,
    );
    const { campaign } = (await res.json().catch(() => ({}))) as { campaign?: { id?: string; name?: string } };
    return res.ok && campaign?.id && campaign.name ? { id: campaign.id, name: campaign.name } : undefined;
  },
  async costs({ from, to, settings: s, secrets, fetch }) {
    const token = secrets["accessToken"];
    if (!token) throw new Error("no Meta access token saved");
    // By campaign, then the whole account, as Meta leaves archived and deleted campaigns out of the first
    // and counts them in the second (marketing-api/guides/manage-your-ad-object-status).
    const read = async (level: "campaign" | "account") => {
      const out: Cost[] = [];
      let after: string | undefined;
      do {
        const q = new URLSearchParams({
          level,
          time_increment: "1",
          time_range: JSON.stringify({ since: from, until: to }),
          fields: `${level === "campaign" ? "campaign_id,campaign_name," : ""}account_currency,spend,clicks,inline_link_clicks,impressions`,
          limit: "500",
          access_token: token,
          ...(after && { after }),
        });
        const res = await fetch(`${GRAPH}/act_${s.accountId}/insights?${q}`);
        const body = (await res.json().catch(() => ({}))) as Answer;
        if (!res.ok || !body.data) throw new Error(refusal(body.error, res.status));
        for (const r of body.data)
          if ((r.campaign_id || level === "account") && r.date_start && r.account_currency)
            out.push({
              day: r.date_start,
              campaignId: r.campaign_id ?? "",
              campaign: r.campaign_name ?? r.campaign_id ?? "",
              channel: "Paid social",
              spend: Number(r.spend ?? 0),
              currency: r.account_currency,
              // Clicks on its link. The other count has likes and taps on the picture too.
              clicks: Number(r.inline_link_clicks ?? 0),
              impressions: Number(r.impressions ?? 0),
              ...(level === "account" && { whole: true as const }),
            });
        after = body.paging?.next ? body.paging.cursors?.after : undefined;
      } while (after);
      return out;
    };
    return [...(await read("campaign")), ...(await read("account"))];
  },
});
