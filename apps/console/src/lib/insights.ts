import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import type { Side, Spend, Totals } from "@olanva/insights/words";
import { get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

type Brought = { visitors: number; orders: number; qualified: number; won: number; sales: number };
export * from "@olanva/insights/words";
export type Model = "last" | "first";
export type Performance = {
  since: string | null;
  days: number;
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
export type Did = { eventId: string; at: string; type: string; name: string | null; products: { id: string; name: string | null }[]; value: number | null; currency: string | null; page: string | null };
export type Visit = { at: string; until: string; channel: string | null; campaign: string | null; source: string; place: string | null; did: Did[] };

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

// find is asked of the server, which looks through every company and not only those listed.
export function useCompanies(days: string, find: string) {
  const { path } = useWorkspace();
  return useQuery({ queryKey: ["companies", path, days, find], queryFn: () => get<{ days: number; total: number; companies: Company[] }>(`${path}/companies?${new URLSearchParams({ days, tz, ...(find && { q: find }) })}`), placeholderData: keepPreviousData, staleTime: 60_000 });
}
