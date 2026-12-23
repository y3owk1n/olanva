import { z } from "zod";
import { defineSource, type Cost, type CostInput } from "@olanva/plugin-kit";

// What TikTok ads cost, a campaign a day, from its Business API. TikTok's docs need a browser, so
// the names here are the ones Airbyte's and Singer's TikTok connectors agree on (read 2026-12-22).
const API = "https://business-api.tiktok.com/open_api/v1.3";
// A daily report covers at most 30 days.
const SPAN = 30;
const PAGE = 1000;
const DAY = 86_400_000;
const settings = z.object({
  advertiserId: z
    .string()
    .trim()
    .regex(/^\d{10,25}$/, "the advertiser id, digits only")
    .meta({
      title: "Advertiser id",
      description: "In TikTok Ads Manager, the number beside your account's name. Digits only.",
    }),
});
type S = z.infer<typeof settings>;
type Row = {
  dimensions?: { campaign_id?: string | number; stat_time_day?: string };
  metrics?: { campaign_name?: string; spend?: string; clicks?: string; impressions?: string };
};

// TikTok answers 200 to most mistakes, with a code of its own.
function refusal(code: number | undefined, said: string): string {
  if (code === 40105)
    return `TikTok no longer accepts this access token. Make a new one and connect again. TikTok says: ${said}`;
  if (code === 40001 || code === 40002)
    return `This token can't read the advertiser. Give your app the reporting and ad account permissions, and authorize this advertiser. TikTok says: ${said}`;
  if (code === 40016 || code === 40100 || code === 40133) return "TikTok asked to slow down. The next read tries again";
  return `TikTok answered: ${said}`;
}

async function read<T>({ secrets, fetch }: CostInput<S>, path: string, query: Record<string, string>): Promise<T> {
  const token = secrets["accessToken"];
  if (!token) throw new Error("no TikTok access token saved");
  const res = await fetch(`${API}${path}?${new URLSearchParams(query)}`, { headers: { "access-token": token } });
  const body = (await res.json().catch(() => undefined)) as { code?: number; message?: string; data?: T } | undefined;
  if (!res.ok || body?.code !== 0 || !body.data)
    throw new Error(refusal(body?.code, body?.message ?? `HTTP ${res.status}`));
  return body.data;
}

// Not verified against a live ad account.
export const tiktokSpend = defineSource<S>({
  name: "tiktok-ads-spend",
  title: "TikTok Ads spend",
  kind: "costs",
  platform: "tiktok",
  settings,
  secrets: ["accessToken"],
  guide: [
    "In TikTok API for Business, make an app that may read reports and ad accounts, and wait for TikTok to approve it.",
    "Open the app's advertiser authorization link, choose your ad account, and swap the code it gives for a long-term access token.",
    "In TikTok Ads Manager, copy the advertiser id beside your account's name.",
  ],
  async costs(input) {
    const id = input.settings.advertiserId;
    const { list: about = [] } = await read<{ list?: { currency?: string }[] }>(input, "/advertiser/info/", {
      advertiser_ids: JSON.stringify([id]),
    });
    const currency = about[0]?.currency;
    if (!currency) throw new Error("TikTok didn't say which currency the ad account is in");
    const out: Cost[] = [];
    const end = Date.parse(input.to);
    for (let from = Date.parse(input.from); from <= end; from += SPAN * DAY) {
      const day = (at: number) => new Date(at).toISOString().slice(0, 10);
      for (let page = 1, read_ = 0; ; page++) {
        const { list = [], page_info } = await read<{ list?: Row[]; page_info?: { total_number?: number } }>(
          input,
          "/report/integrated/get/",
          {
            advertiser_id: id,
            service_type: "AUCTION",
            report_type: "BASIC",
            data_level: "AUCTION_CAMPAIGN",
            dimensions: JSON.stringify(["campaign_id", "stat_time_day"]),
            metrics: JSON.stringify(["campaign_name", "spend", "clicks", "impressions"]),
            start_date: day(from),
            end_date: day(Math.min(from + (SPAN - 1) * DAY, end)),
            page: String(page),
            page_size: String(PAGE),
          },
        );
        for (const { dimensions: d, metrics: m } of list)
          if (d?.campaign_id && d.stat_time_day)
            out.push({
              day: d.stat_time_day.slice(0, 10),
              campaignId: String(d.campaign_id),
              campaign: m?.campaign_name || String(d.campaign_id),
              channel: "Paid social",
              spend: Number(m?.spend ?? 0),
              currency,
              clicks: Number(m?.clicks ?? 0),
              impressions: Number(m?.impressions ?? 0),
            });
        read_ += list.length;
        if (!list.length || read_ >= (page_info?.total_number ?? 0)) break;
      }
    }
    return out;
  },
});
