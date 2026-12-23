import { z } from "zod";
import { defineSource, type Cost } from "@olanva/plugin-kit";

// What Pinterest ads cost, a campaign a day, from its v5 OpenAPI file (campaigns/list and campaigns/analytics, read
// 2026-12-23). It answers for 90 days at most. Not verified against a live ad account.
const API = "https://api.pinterest.com/v5";
const MOST = 100;

const settings = z.object({
  adAccountId: z
    .string()
    .trim()
    .regex(/^\d{1,18}$/, "the ad account id, digits only")
    .meta({ title: "Ad account id", description: "Your Pinterest ad account's id. Digits only." }),
});
type Row = {
  CAMPAIGN_ID?: string | number;
  DATE?: string;
  SPEND_IN_MICRO_DOLLAR?: number;
  TOTAL_CLICKTHROUGH?: number;
  TOTAL_IMPRESSION?: number;
};

export const pinterestSpend = defineSource({
  name: "pinterest-ads-spend",
  title: "Pinterest Ads spend",
  kind: "costs",
  platform: "pinterest",
  settings,
  secrets: ["accessToken"],
  guide: [
    "In Pinterest's developer site, open My apps, make an app and wait for its access.",
    "Generate a token for it with the scope ads:read, signed in as someone with a role on the ad account.",
    "Copy the ad account's id from Pinterest Ads Manager.",
  ],
  async costs({ from, to, settings: s, secrets, fetch }) {
    const get = async <T>(path: string, query: Record<string, string> = {}): Promise<T> => {
      const res = await fetch(`${API}/ad_accounts/${s.adAccountId}${path}?${new URLSearchParams(query)}`, {
        headers: { authorization: `Bearer ${secrets["accessToken"] ?? ""}` },
      });
      const body = (await res.json().catch(() => ({}))) as T & { message?: string };
      if (res.status === 401)
        throw new Error("Pinterest no longer accepts this access token. Make a new one and connect again");
      if (res.status === 429) throw new Error("Pinterest asked to slow down. The next read tries again");
      if (!res.ok) throw new Error(`Pinterest answered: ${body.message ?? `HTTP ${res.status}`}`);
      return body;
    };
    const { currency } = await get<{ currency?: string }>("");
    if (!currency) throw new Error("Pinterest didn't say which currency the ad account is in");
    const names = new Map<string, string>();
    for (let bookmark: string | undefined; ;) {
      const page: { items?: { id: string; name?: string }[]; bookmark?: string | null } = await get("/campaigns", {
        page_size: "250",
        // One put away still cost what it did.
        entity_statuses: "ACTIVE,PAUSED,ARCHIVED",
        ...(bookmark && { bookmark }),
      });
      for (const c of page.items ?? []) names.set(String(c.id), c.name ?? String(c.id));
      if (!page.bookmark) break;
      bookmark = page.bookmark;
    }
    const out: Cost[] = [];
    const ids = [...names.keys()];
    for (let i = 0; i < ids.length; i += MOST) {
      const rows = await get<Row[]>("/campaigns/analytics", {
        start_date: from,
        end_date: to,
        campaign_ids: ids.slice(i, i + MOST).join(","),
        columns: "SPEND_IN_MICRO_DOLLAR,TOTAL_CLICKTHROUGH,TOTAL_IMPRESSION",
        granularity: "DAY",
      });
      for (const r of Array.isArray(rows) ? rows : [])
        if (r.CAMPAIGN_ID !== undefined && r.DATE && (r.SPEND_IN_MICRO_DOLLAR || r.TOTAL_IMPRESSION))
          out.push({
            day: r.DATE.slice(0, 10),
            campaignId: String(r.CAMPAIGN_ID),
            campaign: names.get(String(r.CAMPAIGN_ID)) ?? String(r.CAMPAIGN_ID),
            channel: "Paid social",
            spend: (r.SPEND_IN_MICRO_DOLLAR ?? 0) / 1_000_000,
            currency,
            clicks: r.TOTAL_CLICKTHROUGH ?? 0,
            impressions: r.TOTAL_IMPRESSION ?? 0,
          });
    }
    return out;
  },
});
