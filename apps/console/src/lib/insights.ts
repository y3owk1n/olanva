import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import type { Goal, Side, Spend, Totals } from "@olanva/insights/words";
import { get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

// B318: the facts of a visit a report can be narrowed to.
export type Fact = "channel" | "campaign" | "content" | "term" | "site" | "page" | "country" | "device" | "host";
export type Only = Partial<Record<Fact, string>>;
export const FACTS: Record<Fact, string> = {
  channel: "Channel",
  campaign: "Campaign",
  content: "Ad",
  term: "Search words",
  site: "Site",
  page: "Landing page",
  country: "Country",
  device: "Device",
  host: "Linked from",
};

type Brought = { visitors: number; orders: number; qualified: number; won: number; sales: number };
export * from "@olanva/insights/words";
export type Model = "last" | "first";
export type Performance = {
  since: string | null;
  days: number;
  // The first and last day shown, and what it is filtered by (B318, B319).
  from: string;
  to: string;
  only: Only | null;
  // How many sites the business has (B329).
  sites: number;
  // The time before is the one just before, or last year's same days when there are any (B336).
  against: "year" | null;
  year: boolean;
  kind: Side;
  // The sides the workspace sells by, and one it gets events for but does not show (B251).
  views: Side[];
  also: Side | null;
  conversion: string;
  currency: string | null;
  // Whether its people chose the currency (D39).
  chosen: boolean;
  // What was paid in each currency and its worth in the one above, null with no rate known.
  paid: { currency: string; orders: number; amount: number; value: number | null }[];
  // Orders that came with no currency, and with no amount.
  bare: number;
  blank: number;
  // Given back on these days, and off the sales (B269).
  refunds: { count: number; amount: number };
  totals: Totals;
  previous: Totals | null;
  series: ({ day: string; previous: Totals | null } & Totals)[];
  channels: ({ channel: string } & Brought)[];
  campaigns: ({ campaign: string; channel: string } & Brought)[];
  products: { id: string; name: string | null; units: number; sales: number }[];
  spend: Spend | null;
  // What the business keeps of each 100 sold, when it said, and whether what every sale cost is known (B348).
  profit: { margin: number | null; known: boolean };
};
export type Journeys = {
  days: number;
  kind: Side;
  views: Side[];
  steps: string[];
  // How many got to each step or past it. The first is everyone who came.
  reached: number[];
  channels: { channel: string; reached: number[] }[];
  took: { visit: number; people: number; days: number | null }[];
  // The usual days from each step to the next.
  pace: (number | null)[];
};

// B252
export type Company = {
  key: string;
  name: string;
  domain: string | null;
  // Everyone known there. people has the 50 here most lately.
  known: number;
  people: { id: string; name: string | null; email: string | null; lastSeenAt: string | null }[];
  visits: number;
  days: number[];
  lastSeenAt: string | null;
  pages: string[];
  stage: "won" | "qualified" | "lead" | null;
  value: number;
  currency: string | null;
};

// B249: one person's visits, newest first.
export type Did = {
  eventId: string;
  at: string;
  type: string;
  name: string | null;
  products: { id: string; name: string | null }[];
  value: number | null;
  currency: string | null;
  page: string | null;
};
export type Visit = {
  at: string;
  until: string;
  channel: string | null;
  campaign: string | null;
  source: string;
  place: string | null;
  did: Did[];
};

export const RANGES: Record<string, string> = { "7": "7 days", "30": "30 days", "90": "90 days" };
// B319: more of them, by name so a kept link still means it next month.
export const NAMED: Record<string, string> = {
  "1": "Today",
  yesterday: "Yesterday",
  month: "This month",
  "last-month": "Last month",
};
const DATES = /^(\d{4}-\d{2}-\d{2})\.(\d{4}-\d{2}-\d{2})$/;
const dayAt = (d: Date) => d.toLocaleDateString("en-CA");
// What the api is asked for a range: some days up to now, or the first and the last.
export function asked(range: string): Record<string, string> {
  const own = DATES.exec(range);
  if (own) return { from: own[1]!, to: own[2]! };
  const now = new Date();
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (range === "yesterday") return { from: dayAt(new Date(y, m, d - 1)), to: dayAt(new Date(y, m, d - 1)) };
  if (range === "month") return { from: dayAt(new Date(y, m, 1)), to: dayAt(now) };
  if (range === "last-month") return { from: dayAt(new Date(y, m - 1, 1)), to: dayAt(new Date(y, m, 0)) };
  return { days: range };
}
const known = (range: string) => range in RANGES || range in NAMED || DATES.test(range);
const short = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    ...(day.slice(0, 4) !== String(new Date().getFullYear()) && { year: "numeric" }),
  });
// The days in words, as they follow "in": the last 30 days, or Dec 1 to Dec 15.
export function spanOf(p: { days: number; from?: string; to?: string }): string {
  if (!p.from || !p.to || p.to === dayAt(new Date())) return p.days === 1 ? "today" : `the last ${p.days} days`;
  return p.from === p.to ? short(p.from) : `${short(p.from)} to ${short(p.to)}`;
}
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

// The range is in the address, so Performance and Journeys keep it and a link carries it.
export function useRange(usual = "30") {
  const [params, setParams] = useSearchParams();
  const range = params.get("days") ?? usual;
  const set = (changes: Record<string, string | string[] | null>) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        for (const [k, v] of Object.entries(changes)) {
          next.delete(k);
          for (const x of v === null ? [] : [v].flat()) next.append(k, x);
        }
        return next;
      },
      { replace: true },
    );
  const only = Object.fromEntries(
    (Object.keys(FACTS) as Fact[]).flatMap((f) => (params.has(`only.${f}`) ? [[f, params.get(`only.${f}`)!]] : [])),
  ) as Only;
  // Narrowed to one fact more, or back out of it with null.
  const narrow = (fact: Fact, value: string | null, along: Only = {}) =>
    set({ [`only.${fact}`]: value, ...Object.fromEntries(Object.entries(along).map(([f, v]) => [`only.${f}`, v])) });
  return {
    only,
    narrow,
    year: params.get("against") === "year",
    days: known(range) ? range : usual,
    model: (params.get("credit") === "first" ? "first" : "last") as Model,
    steps: params.getAll("step"),
    view: (params.get("side") === "leads" ? "leads" : "shop") as Side,
    set,
  };
}

export function usePerformance(
  days: string,
  model: Model = "last",
  view: Side = "shop",
  only: Only = {},
  year = false,
) {
  const { path } = useWorkspace();
  // The last picture stays while the next one is worked out.
  return useQuery({
    queryKey: ["performance", path, days, model, view, only, year],
    queryFn: () =>
      get<Performance>(
        `${path}/performance?${new URLSearchParams({ ...asked(days), model, view, tz, ...only, ...(year && { against: "year" }) })}`,
      ),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchInterval: 120_000,
  });
}
export function useJourneys(days: string, model: Model, steps: string[], view: Side = "shop") {
  const { path } = useWorkspace();
  const q = new URLSearchParams({ ...asked(days), model, view, tz });
  for (const s of steps) q.append("step", s);
  return useQuery({
    queryKey: ["journeys", path, q.toString()],
    queryFn: () => get<Journeys>(`${path}/journeys?${q}`),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

// B320: visitors and sales by one fact of the visit.
export type By = "site" | "page" | "exit" | "country" | "device" | "content" | "term" | "host";
export type Broken = {
  name: string | null;
  note: string | null;
  visitors: number;
  visits: number;
  quick: number;
  orders: number;
  won: number;
  sales: number;
};
export function useBreakdown(by: By, days: string, model: Model, view: Side, only: Only) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["breakdown", path, by, days, model, view, only],
    queryFn: () =>
      get<{ currency: string | null; rows: Broken[] }>(
        `${path}/breakdown?${new URLSearchParams({ by, ...asked(days), model, view, tz, ...only })}`,
      ),
    staleTime: 60_000,
  });
}
// B324
export type Bought = { people: number; orders: number; sales: number };
export type Returning = {
  currency: string | null;
  first: Bought;
  again: Bought;
  unknown: Bought;
  within: { days: number; of: number; came: number }[];
  typical: number | null;
};
export function useReturning(days: string, model: Model, only: Only) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["returning", path, days, model, only],
    queryFn: () =>
      get<Returning>(`${path}/returning?${new URLSearchParams({ ...asked(days), model, view: "shop", tz, ...only })}`),
    staleTime: 60_000,
  });
}
// B347
export type Heard = {
  currency: string | null;
  of: number;
  answered: number;
  more: number;
  rows: { answer: string; people: number; sales: number; clicks: { channel: string; people: number }[] }[];
};
export function useHeard(days: string, model: Model, view: Side, only: Only) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["heard", path, days, model, view, only],
    queryFn: () => get<Heard>(`${path}/heard?${new URLSearchParams({ ...asked(days), model, view, tz, ...only })}`),
    staleTime: 60_000,
  });
}
// B350
export function useHelped(days: string, model: Model, view: Side, only: Only) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["helped", path, days, model, view, only],
    queryFn: () =>
      get<{ of: number; rows: { channel: string; sales: number }[] }>(
        `${path}/helped?${new URLSearchParams({ ...asked(days), model, view, tz, ...only })}`,
      ),
    staleTime: 60_000,
  });
}
// B351
export type Worth = {
  currency: string | null;
  within: number | null;
  buyers: number;
  rows: { channel: string; buyers: number; first: number; later: number }[];
};
export function useWorth(model: Model) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["worth", path, model],
    queryFn: () => get<Worth>(`${path}/worth?${new URLSearchParams({ days: "30", model, view: "shop", tz })}`),
    staleTime: 60_000,
  });
}
// B327
export type Hour = { day: number; hour: number; visits: number; orders: number; sales: number };
export function useTimes(days: string, model: Model, view: Side, only: Only, enabled: boolean) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["times", path, days, model, view, only],
    enabled,
    queryFn: () =>
      get<{ currency: string | null; hours: Hour[] }>(
        `${path}/times?${new URLSearchParams({ ...asked(days), model, view, tz, ...only })}`,
      ),
    staleTime: 60_000,
  });
}
// B333
export function useGoals() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["goals", path],
    queryFn: () => get<{ goals: Goal[] }>(`${path}/goals`).then((r) => r.goals),
  });
}
// B331
export type Bringer = {
  campaign: string;
  platform: string | null;
  visitors: number;
  orders: number;
  won: number;
  sales: number;
  spend: number | null;
  pages: number;
  costs: boolean;
};
export type LandingPage = {
  id: string;
  name: string;
  url: string;
  site: string;
  path: string;
  covered: boolean;
  seenAt: string | null;
  visitors: number;
  visits: number;
  quick: number;
  orders: number;
  won: number;
  sales: number;
  spend: number | null;
  campaigns: Bringer[];
};
export type Landing = {
  days: number;
  from: string;
  to: string;
  kind: Side;
  views: Side[];
  currency: string | null;
  pages: LandingPage[];
  ideas: { url: string; site: string; path: string; visitors: number }[];
};
export function useLanding(days: string, view: Side) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["landing", path, days, view],
    queryFn: () => get<Landing>(`${path}/landing-pages?${new URLSearchParams({ ...asked(days), view, tz })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
}
// B322
export type Note = { id: string; day: string; text: string; by: string };
export function useNotes(from: string | undefined) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["notes", path, from],
    enabled: !!from,
    queryFn: () => get<{ notes: Note[] }>(`${path}/notes?from=${from}`).then((r) => r.notes),
  });
}
// B321
export type Here = {
  people: number;
  pages: { name: string | null; people: number }[];
  channels: { name: string | null; people: number }[];
  countries: { name: string | null; people: number }[];
};
export function useHere() {
  const { path, ws } = useWorkspace();
  return useQuery({
    queryKey: ["here", path],
    enabled: !ws.shared,
    queryFn: () => get<Here>(`${path}/here`),
    refetchInterval: 15_000,
  });
}
const countries = new Intl.DisplayNames("en", { type: "region" });
export const countryName = (code: string) => {
  try {
    return countries.of(code) ?? code;
  } catch {
    return code;
  }
};
const DEVICES: Record<string, string> = { phone: "Phones", tablet: "Tablets", computer: "Computers" };
// A fact's value as people say it. Empty is the visits that don't say.
export const factName = (f: Fact | By, v: string | null) =>
  !v
    ? {
        site: "Not known",
        page: "No page known",
        exit: "No page known",
        country: "Not known",
        device: "Not known",
        content: "No ad named",
        term: "No words named",
        host: "No link known",
        channel: "Not known",
        campaign: "No campaign",
      }[f]
    : f === "country"
      ? countryName(v)
      : f === "device"
        ? (DEVICES[v] ?? v)
        : v;

// find is asked of the server, which looks through every company and not only those listed.
export function useCompanies(days: string, find: string) {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["companies", path, days, find],
    queryFn: () =>
      get<{ days: number; total: number; companies: Company[] }>(
        `${path}/companies?${new URLSearchParams({ ...asked(days), tz, ...(find && { q: find }) })}`,
      ),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}
