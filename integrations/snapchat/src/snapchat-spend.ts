import { z } from "zod";
import { defineSource, type Cost } from "@olanva/plugin-kit";

// What Snapchat ads cost, a campaign a day (developers.snap.com/marketing-api/Ads-API, read 2026-12-23). Spend is in
// millionths. Not verified against a live ad account.
const API = "https://adsapi.snapchat.com/v1";
const TOKEN = "https://accounts.snapchat.com/login/oauth2/access_token";
const DAY = 86_400_000;
// Days it answers for at once.
const SPAN = 28;

const settings = z.object({
  adAccountId: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[0-9a-f-]{36}$/, "the ad account's id, as Ads Manager shows it")
    .meta({ title: "Ad account id", description: "In Snapchat Ads Manager, under Ad accounts." }),
});
type Point = { start_time?: string; stats?: { spend?: number; swipes?: number; impressions?: number } };
type Stats = {
  timeseries_stats?: {
    timeseries_stat?: { breakdown_stats?: { campaign?: { id?: string; timeseries?: Point[] }[] } };
  }[];
  paging?: { next_link?: string };
};
type Campaigns = { campaigns?: { campaign?: { id?: string; name?: string } }[]; paging?: { next_link?: string } };

// The start of a day where the account is, as Snapchat takes no other time for a day.
export function midnight(day: string, timeZone: string): string {
  const utc = Date.parse(`${day}T00:00:00Z`);
  const offset = (at: number) => {
    const name = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((p) => p.type === "timeZoneName")!.value;
    return name === "GMT" ? "+00:00" : name.slice(3);
  };
  const minutes = (o: string) => (o[0] === "-" ? -1 : 1) * (Number(o.slice(1, 3)) * 60 + Number(o.slice(4, 6)));
  // The offset at that midnight and not at UTC's, as clocks can change between the two.
  const at = offset(utc - minutes(offset(utc)) * 60_000);
  return `${day}T00:00:00.000${at}`;
}

export const snapchatSpend = defineSource({
  name: "snapchat-ads-spend",
  title: "Snapchat Ads spend",
  kind: "costs",
  platform: "snapchat",
  settings,
  secrets: ["clientId", "clientSecret", "refreshToken"],
  guide: [
    "In Snapchat Ads Manager, open Business details, and under Business API make an OAuth app. Copy its client id and secret.",
    "Sign in to it once with the scope snapchat-marketing-api, as Snapchat's Authentication page shows, and copy the refresh token it gives. It doesn't end by itself.",
    "Copy the ad account's id from Ad accounts.",
  ],
  async costs({ from, to, settings: s, secrets, fetch }) {
    const signIn = await fetch(TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: secrets["clientId"] ?? "",
        client_secret: secrets["clientSecret"] ?? "",
        refresh_token: secrets["refreshToken"] ?? "",
        grant_type: "refresh_token",
      }).toString(),
    });
    const { access_token } = (await signIn.json().catch(() => ({}))) as { access_token?: string };
    if (!signIn.ok || !access_token)
      throw new Error("Snapchat refused the client id, secret or refresh token. Sign in to your app again and connect");
    const get = async <T>(url: string): Promise<T> => {
      const res = await fetch(url, { headers: { authorization: `Bearer ${access_token}` } });
      const body = (await res.json().catch(() => ({}))) as T & { debug_message?: string; display_message?: string };
      if (res.status === 429) throw new Error("Snapchat asked to slow down. The next read tries again");
      if (!res.ok)
        throw new Error(`Snapchat answered: ${body.display_message ?? body.debug_message ?? `HTTP ${res.status}`}`);
      return body;
    };
    const account = `${API}/adaccounts/${s.adAccountId}`;
    const { adaccounts = [] } = await get<{ adaccounts?: { adaccount?: { currency?: string; timezone?: string } }[] }>(
      account,
    );
    const { currency, timezone = "UTC" } = adaccounts[0]?.adaccount ?? {};
    if (!currency) throw new Error("Snapchat didn't say which currency the ad account is in");
    const names = new Map<string, string>();
    for (let url: string | undefined = `${account}/campaigns?limit=1000`; url;) {
      const page: Campaigns = await get<Campaigns>(url);
      for (const { campaign: c } of page.campaigns ?? []) if (c?.id) names.set(c.id, c.name ?? c.id);
      url = page.paging?.next_link;
    }
    const plus = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);
    const out: Cost[] = [];
    for (let day = from; day <= to; day = plus(day, SPAN)) {
      const last = plus(day, SPAN - 1) < to ? plus(day, SPAN - 1) : to;
      const query = new URLSearchParams({
        breakdown: "campaign",
        granularity: "DAY",
        fields: "spend,swipes,impressions",
        start_time: midnight(day, timezone),
        end_time: midnight(plus(last, 1), timezone),
        omit_empty: "true",
        limit: "200",
      });
      for (let url: string | undefined = `${account}/stats?${query}`; url;) {
        const page: Stats = await get<Stats>(url);
        const campaigns = (page.timeseries_stats ?? []).flatMap(
          (x) => x.timeseries_stat?.breakdown_stats?.campaign ?? [],
        );
        for (const c of campaigns)
          for (const p of c.timeseries ?? [])
            if (c.id && p.start_time && p.stats && (p.stats.spend || p.stats.impressions))
              out.push({
                day: p.start_time.slice(0, 10),
                campaignId: c.id,
                campaign: names.get(c.id) ?? c.id,
                channel: "Paid social",
                spend: (p.stats.spend ?? 0) / 1_000_000,
                currency,
                clicks: p.stats.swipes ?? 0,
                impressions: p.stats.impressions ?? 0,
              });
        url = page.paging?.next_link;
      }
    }
    return out;
  },
});
