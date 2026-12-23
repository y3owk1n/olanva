import { z } from "zod";
import { defineSource, type Cost, type CostInput } from "@olanva/plugin-kit";

// What ChatGPT ads cost, a campaign a day, from the Advertiser API's insights (developers.openai.com/ads and
// its openapi.json, read 2026-12-23).
const API = "https://api.ads.openai.com/v1";
const PAGE = 2000;
const settings = z.object({});
type S = z.infer<typeof settings>;
type Row = {
  campaign_id?: string;
  campaign_name?: string;
  readable_time?: string;
  spend?: number;
  clicks?: number;
  impressions?: number;
};

async function read<T>({ secrets, fetch }: CostInput<S>, path: string): Promise<T> {
  const key = secrets["apiKey"];
  if (!key) throw new Error("no Advertiser API key saved");
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${key}` } });
  const body = (await res.json().catch(() => undefined)) as (T & { error?: { message?: string } | string }) | undefined;
  if (res.ok && body) return body;
  if (res.status === 401)
    throw new Error("OpenAI no longer accepts this key. Make a new Advertiser API key and connect again");
  if (res.status === 403)
    throw new Error(
      "This key can't read the ad account's reports. Make an Advertiser API key for the account your campaigns are in",
    );
  if (res.status === 429) throw new Error("OpenAI asked to slow down. The next read tries again");
  const said = typeof body?.error === "string" ? body.error : body?.error?.message;
  throw new Error(`OpenAI answered: ${said ?? `HTTP ${res.status}`}`);
}

// Not verified against a live ad account.
export const chatgptSpend = defineSource<S>({
  name: "chatgpt-ads-spend",
  title: "ChatGPT Ads spend",
  kind: "costs",
  platform: "openai",
  settings,
  secrets: ["apiKey"],
  guide: [
    "In ChatGPT Ads Manager, open Settings and create an Advertiser API key. A read only one is enough.",
    "It is made for one ad account, so connect each account you have.",
  ],
  async costs(input) {
    const { currency_code, timezone } = await read<{ currency_code?: string; timezone?: string }>(input, "/ad_account");
    if (!currency_code) throw new Error("OpenAI didn't say which currency the ad account is in");
    // OpenAI refuses a day that hasn't come yet where the account is.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone ?? "UTC", dateStyle: "short" }).format(
      input.now,
    );
    const until = input.to < today ? input.to : today;
    const out: Cost[] = [];
    for (let after: string | undefined; ;) {
      const query = new URLSearchParams([
        ["aggregation_level", "campaign"],
        ["time_granularity", "daily"],
        [
          "time_ranges[]",
          JSON.stringify({ type: "date_range", since: input.from, until, ...(timezone && { timezone }) }),
        ],
        ...["campaign_id", "campaign_name", "readable_time", "impressions", "clicks", "spend"].map((f) => [
          "fields[]",
          f,
        ]),
        ["limit", String(PAGE)],
        ...(after ? [["after", after]] : []),
      ] as [string, string][]);
      const {
        data = [],
        has_more,
        last_id,
      } = await read<{ data?: Row[]; has_more?: boolean; last_id?: string }>(input, `/ad_account/insights?${query}`);
      for (const r of data)
        // Spend is in whole units of the account's currency, not micros.
        if (r.campaign_id && r.readable_time)
          out.push({
            day: r.readable_time.slice(0, 10),
            campaignId: r.campaign_id,
            campaign: r.campaign_name || r.campaign_id,
            channel: "Paid search",
            spend: Number(r.spend ?? 0),
            currency: currency_code.toUpperCase(),
            clicks: Number(r.clicks ?? 0),
            impressions: Number(r.impressions ?? 0),
          });
      if (!has_more || !last_id || last_id === after) return out;
      after = last_id;
    }
  },
});
