import { z } from "zod";
import { defineSource, type Cost, type CostInput } from "@olanva/plugin-kit";

// What LinkedIn ads cost, a campaign a day, from its Ads Reporting API. The answer has no pages and
// stops at 15,000 rows, so a full one is asked for again in halves (ads-reporting on
// learn.microsoft.com, read 2026-12-22).
const API = "https://api.linkedin.com/rest";
const FULL = 15_000;
const DAY = 86_400_000;
const settings = z.object({
  accountId: z
    .string()
    .trim()
    .regex(/^\d{5,20}$/, "the ad account id, digits only")
    .meta({
      title: "Ad account id",
      description: "In Campaign Manager, the number under the account's name. Digits only.",
    }),
});
type S = z.infer<typeof settings>;
type On = { year: number; month: number; day: number };
type Row = {
  dateRange?: { start?: On };
  pivotValues?: string[];
  costInLocalCurrency?: string;
  clicks?: number;
  impressions?: number;
};

function refusal(body: { message?: string } | undefined, status: number): string {
  const said = body?.message ?? `HTTP ${status}`;
  if (status === 401)
    return `LinkedIn no longer accepts this access token. They last 60 days. Make a new one and connect again. LinkedIn says: ${said}`;
  if (status === 403)
    return `This token can't read the ad account. Give it the r_ads and r_ads_reporting scopes, and its member a role on the account. LinkedIn says: ${said}`;
  if (status === 429) return "LinkedIn asked to slow down. The next read tries again";
  return `LinkedIn answered: ${said}`;
}

async function read<T>({ secrets, fetch }: CostInput<S>, path: string): Promise<T> {
  const token = secrets["accessToken"];
  if (!token) throw new Error("no LinkedIn access token saved");
  const res = await fetch(`${API}${path}`, {
    headers: { authorization: `Bearer ${token}`, "linkedin-version": "202611", "x-restli-protocol-version": "2.0.0" },
  });
  const body = (await res.json().catch(() => undefined)) as (T & { message?: string }) | undefined;
  if (!res.ok || !body) throw new Error(refusal(body, res.status));
  return body;
}

const on = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return `(year:${year},month:${month},day:${date})`;
};
const plus = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

async function daily(input: CostInput<S>, from: string, to: string): Promise<Row[]> {
  const q = `q=analytics&pivot=CAMPAIGN&timeGranularity=DAILY&dateRange=(start:${on(from)},end:${on(to)})&accounts=List(urn%3Ali%3AsponsoredAccount%3A${input.settings.accountId})&fields=dateRange,pivotValues,costInLocalCurrency,clicks,impressions`;
  const { elements = [] } = await read<{ elements?: Row[] }>(input, `/adAnalytics?${q}`);
  if (elements.length < FULL) return elements;
  if (from === to)
    throw new Error(`LinkedIn lists more than ${FULL} campaigns on ${from}, which is more than it answers for`);
  const middle = plus(from, Math.floor((Date.parse(to) - Date.parse(from)) / DAY / 2));
  return [...(await daily(input, from, middle)), ...(await daily(input, plus(middle, 1), to))];
}

// Not verified against a live ad account.
export const linkedinSpend = defineSource<S>({
  name: "linkedin-ads-spend",
  title: "LinkedIn Ads spend",
  kind: "costs",
  platform: "linkedin",
  settings,
  secrets: ["accessToken"],
  secretDays: 60,
  guide: [
    "In LinkedIn's developer portal, open your app, or make one, and ask for the Advertising API under Products.",
    "Open Docs and tools, then OAuth token tools, and make a token with r_ads and r_ads_reporting. It lasts 60 days, then you make another.",
    "In Campaign Manager, copy the number under the ad account's name.",
  ],
  async costs(input) {
    // First, as LinkedIn answers a token that may not read the account with no rows and no reason.
    const account = `/adAccounts/${input.settings.accountId}`;
    const { currency } = await read<{ currency?: string }>(input, account);
    if (!currency) throw new Error("LinkedIn didn't say which currency the ad account is in");
    const rows = (await daily(input, input.from, input.to)).flatMap((r) => {
      const id = r.pivotValues?.[0]?.split(":").at(-1);
      const s = r.dateRange?.start;
      return id && s
        ? [{ id, day: `${s.year}-${String(s.month).padStart(2, "0")}-${String(s.day).padStart(2, "0")}`, r }]
        : [];
    });
    const names = new Map<string, string>();
    const ids = [...new Set(rows.map((x) => x.id))];
    for (let i = 0; i < ids.length; i += 100) {
      const { results = {} } = await read<{ results?: Record<string, { name?: string }> }>(
        input,
        `${account}/adCampaigns?ids=List(${ids.slice(i, i + 100).join(",")})`,
      );
      for (const [id, c] of Object.entries(results)) if (c.name) names.set(id, c.name);
    }
    return rows.map(({ id, day, r }): Cost => ({
      day,
      campaignId: id,
      campaign: names.get(id) ?? id,
      channel: "Paid social",
      spend: Number(r.costInLocalCurrency ?? 0),
      currency,
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
    }));
  },
});
