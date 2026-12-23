import { useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { count, plural } from "@/lib/format";
import { money, useTimes, type Hour, type Model, type Only, type Side } from "@/lib/insights";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const clock = (h: number) => new Intl.DateTimeFormat("en", { hour: "numeric" }).format(new Date(2026, 0, 1, h));

// B327: when people come and when they buy. Stronger is more.
export function Times({ days, model, view, only }: { days: string; model: Model; view: Side; only: Only }) {
  const q = useTimes(days, model, view, only, true);
  const [by, setBy] = useState<"orders" | "visits">("orders");
  const [at, setAt] = useState<Hour>();
  if (!q.data)
    return (
      <div className="p-5 md:p-6">
        {q.error ? (
          <p className="text-sm text-fault">This couldn&apos;t be counted just now.</p>
        ) : (
          <Skeleton className="h-64 rounded-lg" />
        )}
      </div>
    );
  const { hours, currency } = q.data;
  const leads = view === "leads";
  const thing = leads ? "lead" : "order";
  const of = new Map(hours.map((h) => [`${h.day} ${h.hour}`, h]));
  const top = Math.max(1, ...hours.map((h) => h[by]));
  const most = (key: "day" | "hour") => {
    const sums = new Map<number, number>();
    for (const h of hours) sums.set(h[key], (sums.get(h[key]) ?? 0) + h[by]);
    return [...sums].sort((a, b) => b[1] - a[1])[0];
  };
  const [day, hour] = [most("day"), most("hour")];
  const what = by === "visits" ? "visits" : `${thing}s`;
  const shown = at && (of.get(`${at.day} ${at.hour}`) ?? at);
  return (
    <div className="px-5 pt-3 pb-6 md:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          {day?.[1]
            ? `Most ${what} come on ${DAYS[day[0] - 1]}s, and most in a day around ${clock(hour![0])}.`
            : `No ${what} in this time.`}
        </p>
        <Tabs value={by} onValueChange={(v) => setBy(v as typeof by)}>
          <TabsList aria-label="What to count">
            <TabsTrigger value="orders">{leads ? "Leads" : "Orders"}</TabsTrigger>
            <TabsTrigger value="visits">Visits</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="relative mt-4 overflow-x-auto" onPointerLeave={() => setAt(undefined)}>
        <table
          aria-label={`${what} by day and hour`}
          className="w-full min-w-[34rem] table-fixed border-separate border-spacing-0.5 text-xs"
        >
          <thead>
            <tr className="text-muted-foreground">
              <th className="w-12" aria-label="Day" />
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h} scope="col" className="pb-1 text-left font-normal whitespace-nowrap">
                  {h % 6 === 0 ? clock(h) : <span className="sr-only">{clock(h)}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {DAYS.map((name, i) => (
              <tr key={name}>
                <th scope="row" className="text-left font-normal text-muted-foreground">
                  {name.slice(0, 3)}
                </th>
                {Array.from({ length: 24 }, (_, h) => {
                  const x = of.get(`${i + 1} ${h}`);
                  const n = x?.[by] ?? 0;
                  return (
                    <td
                      key={h}
                      onPointerEnter={() => setAt({ day: i + 1, hour: h, visits: 0, orders: 0, sales: 0 })}
                      className="h-6 rounded-[3px] bg-secondary p-0"
                    >
                      <span className="sr-only">{n}</span>
                      {n > 0 && (
                        <span
                          aria-hidden
                          className="block h-full rounded-[3px] bg-flow"
                          style={{ opacity: 0.2 + 0.8 * (n / top) }}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 min-h-5 text-sm text-muted-foreground" aria-live="off">
        {shown
          ? `${DAYS[shown.day - 1]} at ${clock(shown.hour)}: ${plural(shown.visits, "visit")}, ${plural(shown.orders, thing)}${shown.sales ? `, ${money(shown.sales, currency)}` : ""}`
          : `The stronger the colour the more, up to ${count(top)}. Hours are where you are.`}
      </p>
    </div>
  );
}
