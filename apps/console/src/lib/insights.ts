import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

// orders are leads where the workspace sells to businesses, and qualified and won come from its CRM (B251).
export type Totals = { sales: number; orders: number; visitors: number; buyers: number; qualified: number; won: number };
type Brought = { visitors: number; orders: number; qualified: number; won: number; sales: number };
export type Model = "last" | "first";
export type Side = "shop" | "leads";
export type Performance = {
  since: string | null;
  days: number;
  kind: Side;
  // The sides the workspace sells by, and one it gets events for but does not show (B251).
  views: Side[];
  also: Side | null;
  conversion: string;
  currency: string | null;
  other: { currency: string; orders: number }[];
  totals: Totals;
  previous: Totals | null;
  series: ({ day: string; previous: Totals | null } & Totals)[];
  channels: ({ channel: string } & Brought)[];
  campaigns: ({ campaign: string; channel: string } & Brought)[];
  products: { id: string; name: string | null; units: number; sales: number }[];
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
export type Did = { eventId: string; at: string; type: string; name: string | null; products: { id: string; name: string | null }[]; value: number | null; currency: string | null; page: string | null };
export type Visit = { at: string; until: string; channel: string | null; campaign: string | null; source: string; did: Did[] };

export const RANGES = { "7": "7 days", "30": "30 days", "90": "90 days" };
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

// The range is in the address, so Performance and Journeys keep it and a link carries it.
export function useRange(usual: keyof typeof RANGES = "30") {
  const [params, setParams] = useSearchParams();
  const asked = params.get("days") ?? usual;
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
  return { days: asked in RANGES ? asked : usual, model: (params.get("credit") === "first" ? "first" : "last") as Model, steps: params.getAll("step"), view: (params.get("side") === "leads" ? "leads" : "shop") as Side, set };
}

export function usePerformance(days: string, model: Model = "last", view: Side = "shop") {
  const { path } = useWorkspace();
  // The last picture stays while the next one is worked out.
  return useQuery({ queryKey: ["performance", path, days, model, view], queryFn: () => get<Performance>(`${path}/performance?${new URLSearchParams({ days, model, view, tz })}`), placeholderData: keepPreviousData, staleTime: 60_000, refetchInterval: 120_000 });
}
export function useJourneys(days: string, model: Model, steps: string[], view: Side = "shop") {
  const { path } = useWorkspace();
  const q = new URLSearchParams({ days, model, view, tz });
  for (const s of steps) q.append("step", s);
  return useQuery({ queryKey: ["journeys", path, q.toString()], queryFn: () => get<Journeys>(`${path}/journeys?${q}`), placeholderData: keepPreviousData, staleTime: 60_000 });
}

export function useCompanies(days: string) {
  const { path } = useWorkspace();
  return useQuery({ queryKey: ["companies", path, days], queryFn: () => get<{ days: number; companies: Company[] }>(`${path}/companies?${new URLSearchParams({ days, tz })}`), placeholderData: keepPreviousData, staleTime: 60_000 });
}

// Money in the shop's currency. Whole units once it is large enough that cents are noise.
export function money(n: number, currency: string | null): string {
  const cents = Math.abs(n) < 1000 && !Number.isInteger(n) ? 2 : 0;
  const digits = { minimumFractionDigits: cents, maximumFractionDigits: cents };
  try {
    return new Intl.NumberFormat("en", currency ? { style: "currency", currency, ...digits } : digits).format(n);
  } catch {
    return `${n.toLocaleString("en", digits)} ${currency}`;
  }
}
export const share = (part: number, whole: number) => (whole ? part / whole : 0);
export const percent = (x: number) => new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: x > 0 && x < 0.1 ? 1 : 0 }).format(x);
// A product named only by its id, such as fiddle-fig, reads as words.
export const productName = (p: { id: string; name: string | null }) => p.name ?? (/^[a-z][a-z0-9]*([-_][a-z0-9]+)*$/.test(p.id) ? p.id.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase()) : p.id);
