import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { get, type Destination, type Draft, type Module } from "@/lib/api";
import { purposeLabel } from "@/lib/format";
import { arrival, type Arrival } from "@/lib/tracking";
import { useWorkspace } from "@/lib/workspace";

// B263: what came in, and how much of it reached each destination.
export type Cell = {
  event: string;
  destination: string;
  sent: number;
  failed: number;
  waiting: number;
  unsure: number;
  held: { purposes: string[] | null; why: string; n: number }[];
  problem: { eventId: string; message: string | null; fix: string | null; at: string } | null;
};
export type Reach = {
  days: number;
  events: { name: string; count: number; lastSeenAt: string }[];
  cells: Cell[];
  batches: { destination: string; through: string | null; error: string | null }[];
};

export const SPANS = { "1": "24 hours", "7": "7 days", "30": "30 days" };
export function useReach(days: string = "7") {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["reach", path, days],
    queryFn: () => get<Reach>(`${path}/reach?days=${days}`),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
}

// One event on its way to one tool: whether it should go, whether that is live yet, and what
// became of those that came in.
export type Leg = {
  event: string;
  key: string;
  module: Module;
  d: Destination;
  to: Arrival;
  soon: boolean;
  came: number;
  cell: Cell | undefined;
  earlier: number;
  batch: Reach["batches"][number] | undefined;
};
export function legOf(event: string, key: string, draft: Draft, module: Module, reach: Reach): Leg {
  const d = draft.config.destinations[key]!;
  const cell = reach.cells.find((x) => x.event === event && x.destination === key);
  const came = reach.events.find((e) => e.name === event)?.count ?? 0;
  const seen = cell ? cell.sent + cell.failed + cell.waiting + cell.unsure + cell.held.reduce((n, h) => n + h.n, 0) : 0;
  return {
    event,
    key,
    module,
    d,
    to: arrival(d, module, event),
    soon: draft.changes.some((c) => c.item === `destinations.${key}`),
    came,
    cell,
    earlier: Math.max(0, came - seen),
    batch: reach.batches.find((b) => b.destination === key),
  };
}

// Why some were held back, as it reads after because.
export const heldWords = (h: Cell["held"][number]): string =>
  h.purposes
    ? `the visitor hadn't said yes to ${h.purposes.map((p) => purposeLabel(p).toLowerCase()).join(" and ")}`
    : h.why;
