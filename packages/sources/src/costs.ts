import { z } from "zod";
import { parseCsv } from "./csv.js";
import { amountOf, dayOrderOf, decimalOf, momentOf } from "./reading.js";

// B272: what ads cost, from the file an ad tool exports. Exports carry lines above the column
// names, a total below the rows, tabs for commas and the currency in a column's name.
export const PLATFORMS = [
  "google",
  "meta",
  "linkedin",
  "tiktok",
  "microsoft",
  "pinterest",
  "snapchat",
  "reddit",
  "openai",
  "other",
] as const;
// The channel its ads count under. Another place's cost has none of the usual ones.
export const CHANNEL: Record<(typeof PLATFORMS)[number], string> = {
  google: "Paid search",
  microsoft: "Paid search",
  openai: "Paid search",
  meta: "Paid social",
  linkedin: "Paid social",
  tiktok: "Paid social",
  pinterest: "Paid social",
  snapchat: "Paid social",
  reddit: "Paid social",
  other: "Other campaigns",
};

// Every role a column can have, with the names tools give it, the surest first.
const ROLES = {
  campaign: [
    /^campaign( name)?$/i,
    /campaign name/i,
    /^campaign(?!.*(id|status|type|group|objective|budget|start|end))/i,
  ],
  cost: [
    /^(amount spent|total spent|spend|spent|cost|total cost)( *\([^)]*\))?$/i,
    /^(amount spent|total spent|spend|spent|cost)\b(?!.*(per |\/|result|click|conv))/i,
  ],
  day: [/^(day|date|by day|gregorian date|time ?period)$/i, /^(reporting starts|start date.*)$/i],
  until: [/^(reporting ends|end date.*)$/i],
  id: [/^campaign[ _]?id$/i],
  currency: [/^(currency|currency code|account currency)$/i],
  clicks: [/^clicks( \(all\))?$/i, /^(link )?clicks\b/i],
  impressions: [/^impr(essions|\.)?$/i],
} as const;
export type CostRole = keyof typeof ROLES;
const roleKeys = Object.keys(ROLES) as [CostRole, ...CostRole[]];

const DAY = 86_400_000;
const LONGEST = 400;
const day = z.iso.date();
export const costSpec = z.object({
  platform: z.enum(PLATFORMS),
  // Which column holds what. Left out, it is read from the columns' names.
  columns: z.partialRecord(z.enum(roleKeys), z.string()).optional(),
  // For a file that doesn't say.
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "a three letter currency, such as USD")
    .optional(),
  dates: z.enum(["dmy", "mdy"]).optional(),
  period: z
    .object({ from: day, to: day })
    .refine((p) => p.from <= p.to, "The last day is before the first")
    .refine((p) => (Date.parse(p.to) - Date.parse(p.from)) / DAY < LONGEST, `At most ${LONGEST} days`)
    .optional(),
});
export type CostSpec = z.infer<typeof costSpec>;
export type CostRow = {
  day: string;
  campaignId: string;
  campaign: string;
  spend: number;
  currency: string;
  clicks: number;
  impressions: number;
};
export type CostFile = {
  header: string[];
  columns: Partial<Record<CostRole, string>>;
  // What only a person can say, before it can go in.
  needs: ("campaign" | "cost" | "period" | "currency" | "dates")[];
  ask: string | null;
  currency: string | null;
  // Whether the file itself says its currency.
  said: boolean;
  rows: CostRow[];
  skipped: { line: number; why: string }[];
};

const TOTAL = /^((grand|overall) )?totals?( of \d.*| ?[-:].*)?$/i;
const EMPTY = /^(-+|n\/a)?$/i;
const iso = (at: number) => new Date(at).toISOString().slice(0, 10);

// A cost over several days, evenly, with the last day taking what rounding leaves.
export function spread(from: string, to: string, n: number): [day: string, part: number][] {
  const start = Date.parse(from);
  const days = Math.round((Date.parse(to) - start) / DAY) + 1;
  return Array.from({ length: days }, (_, i) => [iso(start + i * DAY), n / days]);
}

export function readCosts(text: string, spec: CostSpec): CostFile {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/, 40);
  const comma = [",", "\t", ";"]
    .map((c) => ({ c, n: Math.max(...lines.map((l) => l.split(c).length)) }))
    .sort((a, b) => b.n - a.n)[0]!.c;
  const all = parseCsv(text, comma).map((r) => r.map((x) => x.trim()));
  const find = (row: string[], role: CostRole) =>
    ROLES[role].reduce<string | undefined>((hit, like) => hit ?? row.find((c) => like.test(c)), undefined);
  // The column names are on the first line that has both a campaign and a cost.
  const at = Math.max(
    0,
    all
      .slice(0, 40)
      .findIndex((r) =>
        spec.columns?.campaign && spec.columns.cost
          ? r.includes(spec.columns.campaign) && r.includes(spec.columns.cost)
          : find(r, "campaign") && find(r, "cost"),
      ),
  );
  const header = all[at] ?? [];
  const columns: CostFile["columns"] = {};
  for (const role of roleKeys) {
    const c = spec.columns ? spec.columns[role] : find(header, role);
    if (c && header.includes(c)) columns[role] = c;
  }
  // A last day belongs to a first one. Beside a plain day it is when the campaign ends.
  if (!spec.columns && columns.until && !(columns.day && /start/i.test(columns.day))) delete columns.until;
  const body = all.slice(at + 1);
  const of = (r: string[], role: CostRole) => (columns[role] ? (r[header.indexOf(columns[role])] ?? "") : "");
  const values = (role: CostRole) => (columns[role] ? body.map((r) => of(r, role)) : []);
  const decimal = decimalOf(values("cost"));
  const counted = { clicks: decimalOf(values("clicks")), impressions: decimalOf(values("impressions")) };
  const said = dayOrderOf([...values("day"), ...values("until")]);
  const order = said.order ?? spec.dates;
  const named = /\(([A-Z]{3})\)/.exec(columns.cost ?? "")?.[1];
  const needs: CostFile["needs"] = [];
  if (!columns.campaign) needs.push("campaign");
  if (!columns.cost) needs.push("cost");
  if (!columns.day && !spec.period) needs.push("period");
  if (said.ask && !order) needs.push("dates");
  const fallback = named ?? spec.currency ?? null;

  const skipped: CostFile["skipped"] = [];
  const rows = new Map<string, CostRow>();
  let bare = false;
  if (columns.campaign && columns.cost)
    body.forEach((r, i) => {
      // A line of its own below the rows, such as a copyright.
      if (r.length === 1 && header.length > 1) return;
      const skip = (why: string) => void skipped.push({ line: at + i + 2, why });
      const campaign = of(r, "campaign");
      // Counting a total would double everything.
      if (TOTAL.test(campaign) || TOTAL.test(r[0] ?? "")) return skip("a total of the other rows");
      if (EMPTY.test(campaign)) return skip("no campaign");
      const cost = of(r, "cost");
      const spend = EMPTY.test(cost) ? 0 : amountOf(cost, decimal);
      if (spend === undefined) return skip(`${JSON.stringify(cost)} is not an amount`);
      let [from, to] = [spec.period?.from, spec.period?.to];
      if (columns.day) {
        const [a, z_] = [of(r, "day"), of(r, "until")].map((v) => (v ? momentOf(v, order) : undefined));
        if (!a) return skip(`${JSON.stringify(of(r, "day"))} is not a date`);
        [from, to] = [iso(a.getTime()), iso((z_ ?? a).getTime())];
        if (to < from || (Date.parse(to) - Date.parse(from)) / DAY >= LONGEST) return skip("its days don't make sense");
      }
      const own = of(r, "currency").toUpperCase();
      if (own && !/^[A-Z]{3}$/.test(own)) return skip(`${JSON.stringify(own)} is not a currency, such as USD`);
      const currency = own || fallback;
      if (!currency) bare = true;
      const n = (role: "clicks" | "impressions") => Math.max(0, amountOf(of(r, role), counted[role]) ?? 0);
      const [clicks, impressions] = [n("clicks"), n("impressions")];
      // An ad or a keyword a row adds up to its campaign.
      const id = of(r, "id") || campaign;
      const days = from && to ? spread(from, to, 1) : [["", 1] as [string, number]];
      for (const [d, part] of days) {
        const x = rows.get(`${d}\n${id}`) ?? {
          day: d,
          campaignId: id,
          campaign,
          spend: 0,
          currency: currency ?? "",
          clicks: 0,
          impressions: 0,
        };
        if (x.currency !== (currency ?? "")) return skip("the same campaign and day is in another currency above");
        x.spend += spend * part;
        x.clicks += clicks * part;
        x.impressions += impressions * part;
        rows.set(`${d}\n${id}`, x);
      }
    });
  if (bare || (!rows.size && !fallback && !columns.currency)) needs.push("currency");
  return {
    header: header.filter(Boolean),
    columns,
    needs,
    ask: needs.includes("dates") ? said.ask! : null,
    currency: fallback,
    said: !!(columns.currency || named),
    rows: [...rows.values()],
    skipped,
  };
}
