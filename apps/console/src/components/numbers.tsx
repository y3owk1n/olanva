import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { count } from "@/lib/format";
import { before, money, percent, share, type Note, type Performance, type Totals } from "@/lib/insights";
import { NoteList } from "@/components/notes";
import { cn } from "@/lib/utils";

type Metric = {
  key: string;
  label: string;
  value: (t: Totals) => number;
  show: (n: number) => string;
  axis?: (n: number) => string;
  plain?: true;
};
const compact = (n: number) =>
  new Intl.NumberFormat("en", { notation: n >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n);

function metricsOf(p: Pick<Performance, "kind" | "currency" | "totals" | "spend" | "profit" | "only">): Metric[] {
  // Spending more is neither good nor bad, so its move has no colour.
  const spend: Metric[] = p.spend
    ? [
        {
          key: "spend",
          label: "Ad spend",
          value: (t) => t.spend,
          show: (n) => money(n, p.spend!.currency),
          axis: compact,
          plain: true,
        },
      ]
    : [];
  // B348. What ads cost isn't known under a filter, so nor is this.
  if (p.profit.known && !p.only)
    spend.push({
      key: "profit",
      label: p.spend ? "Profit after ads" : "Profit",
      value: (t) => t.made - t.spend,
      show: (n) => money(n, p.currency),
      axis: compact,
    });
  const leads = p.kind === "leads";
  const sales: Metric = {
    key: "sales",
    label: "Sales",
    value: (t) => t.sales,
    show: (n) => money(n, p.currency),
    axis: compact,
  };
  const crm = p.totals.qualified > 0 || p.totals.won > 0;
  if (leads)
    return [
      { key: "orders", label: "Leads", value: (t) => t.orders, show: count, axis: compact },
      // Nothing from a CRM yet, and zeros would read as bad news.
      ...(crm
        ? [
            { key: "qualified", label: "Qualified", value: (t: Totals) => t.qualified, show: count, axis: compact },
            { key: "won", label: "Sales closed", value: (t: Totals) => t.won, show: count, axis: compact },
            { ...sales, label: "Won revenue" },
          ]
        : [
            { key: "visitors", label: "Visitors", value: (t: Totals) => t.visitors, show: count, axis: compact },
            {
              key: "rate",
              label: "Visitors who became a lead",
              value: (t: Totals) => share(t.buyers, t.visitors),
              show: percent,
              axis: percent,
            },
          ]),
      ...spend,
    ];
  return [
    sales,
    { key: "orders", label: "Orders", value: (t) => t.orders, show: count, axis: compact },
    { key: "visitors", label: "Visitors", value: (t) => t.visitors, show: count, axis: compact },
    {
      key: "rate",
      label: "Visitors who bought",
      value: (t) => share(t.buyers, t.visitors),
      show: percent,
      axis: percent,
    },
    ...spend,
  ];
}

// Whole weeks ending today, so the first few days can fall away.
function weeks(series: Performance["series"]): Performance["series"] {
  const add = (xs: Totals[]) =>
    xs.reduce(
      (a, x) => ({
        sales: a.sales + x.sales,
        orders: a.orders + x.orders,
        visitors: a.visitors + x.visitors,
        made: a.made + x.made,
        buyers: a.buyers + x.buyers,
        qualified: a.qualified + x.qualified,
        won: a.won + x.won,
        spend: a.spend + x.spend,
      }),
      { sales: 0, orders: 0, visitors: 0, buyers: 0, qualified: 0, won: 0, spend: 0, made: 0 },
    );
  const out: Performance["series"] = [];
  for (let end = series.length; end >= 7; end -= 7) {
    const w = series.slice(end - 7, end);
    out.unshift({ day: w[0]!.day, ...add(w), previous: w[0]!.previous ? add(w.map((d) => d.previous!)) : null });
  }
  return out;
}

const dayName = (d: string, long = false) =>
  new Intl.DateTimeFormat(
    "en",
    long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" },
  ).format(new Date(`${d}T12:00:00`));

// A long amount is drawn smaller, so five fit side by side whatever the currency.
const Big = ({ text }: { text: string }) => (
  <span
    className={cn(
      "mt-1 flex h-[1.75rem] items-end font-display leading-none font-semibold tracking-[-0.02em] whitespace-nowrap",
      text.length > 12 ? "text-[1.15rem]" : text.length > 9 ? "text-[1.45rem]" : "text-[1.75rem]",
    )}
  >
    {text}
  </span>
);

// B246: the headline numbers, each with how it moved. Picking one draws it below.
// height is the drawing's, smaller where it is not the page's subject.
export function Numbers({
  p,
  faded = false,
  footer,
  height = "h-64",
  notes = [],
}: {
  p: Performance;
  faded?: boolean;
  footer?: ReactNode;
  height?: string;
  notes?: Note[];
}) {
  const metrics = useMemo(() => metricsOf(p), [p]);
  const [picked, setPicked] = useState(metrics[0]!.key);
  const m = metrics.find((x) => x.key === picked) ?? metrics[0]!;
  // Three months are drawn by the week, as a day is mostly noise at that length.
  const weekly = p.days > 30;
  const days = useMemo(() => (weekly ? weeks(p.series) : p.series), [p, weekly]);
  // Kept the same between renders, as a new list makes the chart draw itself again.
  const data = useMemo(
    () => days.map((d) => ({ day: d.day, now: m.value(d), before: d.previous ? m.value(d.previous) : undefined })),
    [days, m],
  );
  // A note sits on its day, or on the week it falls in.
  const at = (n: Note) => days.findLast((d) => d.day <= n.day)?.day;
  const inside = notes.filter((n) => n.day <= p.to && at(n));
  const noted = (day: string) => inside.filter((n) => at(n) === day).map((n) => n.text);
  return (
    <section
      aria-label="Your numbers"
      className={cn("overflow-hidden rounded-xl border bg-card transition-opacity duration-200", faded && "opacity-60")}
    >
      <div
        role="tablist"
        aria-label="Number to draw"
        className={cn(
          "grid grid-cols-2 border-b",
          metrics.length === 5
            ? "lg:grid-cols-5 print:grid-cols-5"
            : metrics.length === 4
              ? "lg:grid-cols-4 print:grid-cols-4"
              : "lg:grid-cols-3 print:grid-cols-3",
        )}
      >
        {metrics.map((x) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            aria-selected={x.key === m.key}
            onClick={() => setPicked(x.key)}
            className="group relative flex flex-col items-start border-r px-5 py-4 text-left outline-none last:border-r-0 max-lg:last:nth-[odd]:col-span-2 hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-lg:nth-[2n]:border-r-0 max-lg:nth-[n+3]:border-t print:col-span-1! print:border-t-0! print:not-last:border-r! aria-selected:bg-background/60"
          >
            <span
              aria-hidden
              className="absolute inset-x-0 bottom-0 h-0.5 origin-left scale-x-0 bg-flow transition-transform duration-200 ease-out group-aria-selected:scale-x-100"
            />
            <span className="block text-sm text-muted-foreground">{x.label}</span>
            <Big text={x.show(x.value(p.totals))} />
            <Moved
              now={x.value(p.totals)}
              before={p.previous ? x.value(p.previous) : null}
              show={x.show}
              {...(x.plain && { plain: true })}
            />
            {x.key === "sales" && p.refunds.count > 0 && (
              <span className="mt-1 block text-xs text-muted-foreground">
                after {money(p.refunds.amount, p.currency)} refunded
              </span>
            )}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={m.label} className="px-3 pt-5 pb-3 sm:px-5">
        <ChartContainer
          config={{ now: { label: m.label, color: "var(--flow)" } }}
          className={cn("aspect-auto w-full", height)}
        >
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="day"
              tickLine={false}
              axisLine={false}
              tickMargin={10}
              minTickGap={36}
              interval="equidistantPreserveEnd"
              tickFormatter={(d: string) => dayName(d)}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={44}
              tickCount={4}
              tickFormatter={(n: number) => (m.axis ?? m.show)(n)}
            />
            <ChartTooltip
              cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                return d ? (
                  <Tip
                    day={`${weekly ? "Week from " : ""}${dayName(d.day, true)}${d.day === data.at(-1)!.day ? ", so far" : ""}`}
                    now={m.show(d.now)}
                    before={d.before === undefined ? undefined : m.show(d.before)}
                    label={m.label}
                    days={p.days}
                    notes={noted(d.day)}
                  />
                ) : null;
              }}
            />
            {data
              .filter((d) => noted(d.day).length)
              .map((d) => (
                <ReferenceLine
                  key={d.day}
                  x={d.day}
                  stroke="var(--foreground)"
                  strokeOpacity={0.35}
                  strokeDasharray="3 3"
                  label={({ viewBox }: { viewBox?: { x?: number; y?: number } }) => (
                    <circle cx={viewBox?.x} cy={viewBox?.y} r={4} fill="var(--foreground)" />
                  )}
                />
              ))}
            {p.previous && (
              <Line
                dataKey="before"
                type="monotone"
                stroke="var(--muted-foreground)"
                strokeOpacity={0.45}
                strokeWidth={1.5}
                dot={false}
                activeDot={false}
                animationDuration={400}
              />
            )}
            <Area
              dataKey="now"
              type="monotone"
              stroke="var(--flow)"
              strokeWidth={2}
              fill="var(--flow)"
              fillOpacity={0.1}
              dot={false}
              activeDot={{ r: 5, stroke: "var(--card)", strokeWidth: 2 }}
              animationDuration={500}
            />
          </ComposedChart>
        </ChartContainer>
        <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 px-1 text-xs text-muted-foreground">
          {p.previous && (
            <>
              <span className="flex items-center gap-2">
                <span className="h-0.5 w-4 rounded-full bg-flow" aria-hidden />{" "}
                {p.days === 1 ? "This day" : `These ${p.days} days`}
              </span>
              <span className="flex items-center gap-2">
                <span className="h-0.5 w-4 rounded-full bg-muted-foreground/45" aria-hidden />{" "}
                {before(p.days, p.against).replace(/^t/, "T")}
              </span>
            </>
          )}
          <span className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-1">{footer}</span>
        </div>
        {/* Results draws this with no workspace around it, and has no notes. */}
        {inside.length > 0 && <NoteList notes={inside} />}
      </div>
      <div className="sr-only">
        <table>
          <caption>
            {m.label} by {weekly ? "week" : "day"}
          </caption>
          <tbody>
            {data.map((d) => (
              <tr key={d.day}>
                <th scope="row">{dayName(d.day, true)}</th>
                <td>{m.show(d.now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// How a number moved against the same time before.
function Moved({
  now,
  before,
  plain = false,
  show,
}: {
  now: number;
  before: number | null;
  plain?: boolean;
  show?: (n: number) => string;
}) {
  if (before === null)
    return <span className="mt-2 block text-xs text-muted-foreground">Nothing earlier to compare</span>;
  if (before === 0)
    return <span className="mt-2 block text-xs text-muted-foreground">{now ? "None before" : "None, as before"}</span>;
  // A share of a loss means nothing.
  if (show && (now < 0 || before < 0))
    return <span className="mt-2 block text-xs text-muted-foreground">{show(before)} before</span>;
  const change = now / before - 1;
  if (Math.abs(change) < 0.005) return <span className="mt-2 block text-xs text-muted-foreground">Same as before</span>;
  const up = change > 0;
  const Icon = up ? ArrowUp : ArrowDown;
  return (
    <span className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
      <Icon className={cn("size-3.5", plain ? "" : up ? "text-flow" : "text-fault")} aria-hidden />
      <span className="font-medium text-foreground">{percent(Math.abs(change))}</span> {up ? "up" : "down"}
    </span>
  );
}

function Tip({
  day,
  now,
  before,
  label,
  days,
  notes,
}: {
  day: string;
  now: string;
  before: string | undefined;
  label: string;
  days: number;
  notes: string[];
}) {
  return (
    <div className="grid gap-1.5 rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
      <span className="text-muted-foreground">{day}</span>
      <span className="flex items-center gap-2">
        <span className="h-0.5 w-3 rounded-full bg-flow" aria-hidden />
        <span className="text-sm font-semibold">{now}</span>
        <span className="text-muted-foreground">{label.toLowerCase()}</span>
      </span>
      {before !== undefined && (
        <span className="flex items-center gap-2">
          <span className="h-0.5 w-3 rounded-full bg-muted-foreground/45" aria-hidden />
          <span className="font-medium">{before}</span>
          <span className="text-muted-foreground">
            {days} {days === 1 ? "day" : "days"} earlier
          </span>
        </span>
      )}
      {notes.map((n) => (
        <span key={n} className="max-w-56 border-t pt-1.5 font-medium">
          {n}
        </span>
      ))}
    </div>
  );
}

// A ranked list, longest bar first, each row its name, its number and what else there is to say.
type RankedRow = { key: string; name: string; size: number; value: string; note?: string; quiet?: boolean };
// onPick: what picking a row does, such as narrowing the page to it.
export function Ranked({
  label,
  rows,
  onPick,
}: {
  label: string;
  rows: RankedRow[];
  onPick?: (key: string, row: RankedRow) => void;
}) {
  const top = Math.max(...rows.map((r) => r.size), 0);
  return (
    <ol aria-label={label} className="grid gap-4">
      {rows.map((r) => (
        <li key={r.key}>
          <div className="mb-1.5 flex items-baseline justify-between gap-4">
            {onPick ? (
              <button
                type="button"
                title={`Only ${r.name}`}
                onClick={() => onPick(r.key, r)}
                className={cn(
                  "min-w-0 truncate rounded-sm text-left font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  r.quiet && "text-muted-foreground",
                )}
              >
                {r.name}
              </button>
            ) : (
              <span className={cn("min-w-0 truncate font-medium", r.quiet && "text-muted-foreground")}>{r.name}</span>
            )}
            <span className="shrink-0 font-semibold">{r.value}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-r-sm bg-secondary">
            <div
              className={cn(
                "h-full origin-left rounded-r-sm transition-[width] duration-500 ease-out",
                r.quiet ? "bg-muted-foreground/40" : "bg-flow",
              )}
              style={{ width: `${top ? Math.max(r.size ? 1 : 0, (r.size / top) * 100) : 0}%` }}
            />
          </div>
          {r.note && <p className="mt-1.5 text-xs text-muted-foreground">{r.note}</p>}
        </li>
      ))}
    </ol>
  );
}
