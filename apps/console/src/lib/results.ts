import { useQueries } from "@tanstack/react-query";
import { get, type Workspace } from "@/lib/api";
import { SAYS_IT } from "@/lib/missing";
import { asked, type Performance, type Side, type Totals } from "@/lib/insights";

// B311: several workspaces' numbers as one. Each comes from its own Performance, so the two never
// disagree, and only from workspaces the person is in.

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const sells = (w: Workspace, side: Side) => w.kind === "both" || w.kind === side;

export type Brand = { w: Workspace; p: Performance | undefined; error: Error | null };
export function useBrands(list: Workspace[], side: Side, days: string, currency: string | null): Brand[] {
  return useQueries({
    queries: list.map((w) => ({
      queryKey: ["performance", `/w/${w.id}`, days, "last", side, currency],
      queryFn: () =>
        get<Performance>(
          `/w/${w.id}/performance?${new URLSearchParams({ ...asked(days), model: "last", view: side, tz, currency: currency! })}`,
        ),
      enabled: !!currency,
      staleTime: 60_000,
      ...SAYS_IT,
    })),
  }).map((q, i) => ({ w: list[i]!, p: q.data, error: q.error }));
}

const KEYS = ["sales", "orders", "visitors", "buyers", "qualified", "won", "spend", "made"] as const;
const sum = (xs: Totals[]): Totals =>
  Object.fromEntries(KEYS.map((k) => [k, xs.reduce((n, x) => n + x[k], 0)])) as Totals;

// What was paid where no rate is known, which is in none of the sums (D39).
export const leftOut = (p: Performance) =>
  [...p.paid.filter((x) => x.value === null), ...(p.spend?.left ?? [])].map(({ currency, amount }) => ({
    currency,
    amount,
  }));
// Whether it sold or was visited at all, and so counts when asking if the time before can be compared.
export const busy = (p: Performance) =>
  p.totals.sales !== 0 || p.totals.orders > 0 || p.totals.visitors > 0 || p.totals.spend > 0;
export const isNew = (p: Performance) => busy(p) && !p.previous;

// One Performance out of many, for the pictures that draw one. Compared with the time before only
// when each of them has one, as a brand that wasn't measured then would read as growth.
export function together(ps: Performance[]): Performance {
  const all = ps.filter(busy);
  const first = (all[0] ?? ps[0])!;
  const compare = all.length > 0 && all.every((p) => p.previous);
  const spent = all.flatMap((p) => (p.spend ? [p.spend] : []));
  return {
    ...first,
    totals: sum(all.map((p) => p.totals)),
    previous: compare ? sum(all.map((p) => p.previous!)) : null,
    series: first.series.map((d, i) => ({
      day: d.day,
      ...sum(all.map((p) => p.series[i]!)),
      previous: compare ? sum(all.map((p) => p.series[i]!.previous!)) : null,
    })),
    channels: [],
    campaigns: [],
    products: [],
    paid: [],
    profit: { margin: null, known: all.length > 0 && all.every((p) => p.profit.known) },
    spend: spent.length
      ? {
          ...spent[0]!,
          total: spent.reduce((n, s) => n + s.total, 0),
          sales: spent.reduce((n, s) => n + s.sales, 0),
          orders: spent.reduce((n, s) => n + s.orders, 0),
          won: spent.reduce((n, s) => n + s.won, 0),
          previous: null,
          left: [],
          ended: [],
          elsewhere: null,
          campaigns: [],
        }
      : null,
  };
}
