import type { ReactNode } from "react";
import { Link } from "react-router";
import { ChartLine, CircleHelp } from "lucide-react";
import { PageHeader } from "@/app/shell";
import { Numbers, Ranked, whatChanged } from "@/components/numbers";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { count, plural } from "@/lib/format";
import { money, percent, productName, RANGES, share, usePerformance, useRange, type Model, type Performance } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { Failed } from "@/lib/workspace";

// The time everything on a page is for.
export function RangePicker({ days, onChange }: { days: string; onChange: (d: string) => void }) {
  return (
    <Tabs value={days} onValueChange={onChange}>
      <TabsList aria-label="Time to show">
        {Object.entries(RANGES).map(([k, label]) => (
          <TabsTrigger key={k} value={k}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
export function CreditPicker({ model, onChange }: { model: Model; onChange: (m: Model) => void }) {
  return (
    <Tabs value={model} onValueChange={(v) => onChange(v as Model)}>
      <TabsList aria-label="Which visit gets the credit">
        <TabsTrigger value="last">Last visit</TabsTrigger>
        <TabsTrigger value="first">First visit</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export function NothingYet({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ChartLine />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link to="../sources" relative="path">
            Open sources
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

// B246, B247: how sales are doing and where they come from.
export function PerformancePage() {
  const { days, model, set } = useRange();
  const q = usePerformance(days, model);
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const p = q.data;
  return (
    <>
      <PageHeader title="Performance" lede={(p && whatChanged(p)) ?? "How sales are doing, and what brought them."}>
        <RangePicker days={days} onChange={(d) => set({ days: d })} />
      </PageHeader>
      {!p ? (
        <div className="grid gap-6">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : !p.totals.visitors && !p.totals.orders ? (
        <NothingYet title={`Nothing in the last ${p.days} days`}>Sales and visitors show up here as soon as your site sends events.</NothingYet>
      ) : (
        <div className="grid gap-6">
          <Numbers p={p} faded={q.isPlaceholderData} footer={<HowCounted p={p} />} />
          <div className={cn("grid items-start gap-6 transition-opacity duration-200 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]", q.isPlaceholderData && "opacity-60")}>
            <div className="grid gap-6">
              <Channels p={p} model={model} onModel={(m) => set({ credit: m === "first" ? m : null })} />
              {p.campaigns.length > 0 && (
                <Card title="Campaigns">
                  <Ranked label="Campaigns" rows={p.campaigns.slice(0, 5).map((x) => ({ key: `${x.channel} ${x.campaign}`, name: x.campaign, size: x.sales || x.orders, value: worth(p, x), note: `${x.channel}, ${plural(x.visitors, "visitor")}` }))} />
                </Card>
              )}
            </div>
            {p.products.length > 0 && (
              <Card title="What sold best">
                <Ranked label="Best sellers" rows={p.products.map((x) => ({ key: x.id, name: productName(x), size: x.sales || x.units, value: x.sales ? money(x.sales, p.currency) : count(x.units), ...(x.sales && { note: `${count(x.units)} sold` }) }))} />
              </Card>
            )}
          </div>
        </div>
      )}
    </>
  );
}

// What a channel brought: money where there is some, else how many.
const worth = (p: Performance, x: { sales: number; orders: number }) => (p.totals.sales ? money(x.sales, p.currency) : count(x.orders));

function Channels({ p, model, onModel }: { p: Performance; model: Model; onModel: (m: Model) => void }) {
  const thing = p.kind === "leads" ? "lead" : "order";
  return (
    <Card title={p.kind === "leads" ? "What brought your leads" : "What brought your sales"} action={<CreditPicker model={model} onChange={onModel} />}>
      <Ranked
        label="Channels"
        rows={p.channels.map((c) => ({
          key: c.channel,
          name: c.channel,
          size: p.totals.sales ? c.sales : c.orders,
          value: worth(p, c),
          quiet: c.channel === "Not known",
          note:
            c.channel === "Not known"
              ? `${plural(c.orders, thing)} from people who allowed no id, or never came to the site`
              : `${plural(c.orders, thing)} from ${plural(c.visitors, "visitor")}${c.visitors && c.orders <= c.visitors ? `, ${percent(share(c.orders, c.visitors))}` : ""}`,
        }))}
      />
    </Card>
  );
}

export function Card({ title, lede, action, children }: { title: string; lede?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-5 md:p-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div>
          <h2 className="text-xl font-semibold">{title}</h2>
          {lede && <p className="mt-1 text-sm text-muted-foreground">{lede}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export function HowCounted({ p }: { p: Performance }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1.5 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <CircleHelp className="size-3.5" /> How this is counted
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 text-sm">
        <ul className="grid gap-3">
          <li>
            <span className="font-medium">Each {p.kind === "leads" ? "lead" : "order"} counts once</span>, even when your site and your server both send it. Refunds aren&apos;t taken off.
          </li>
          <li>
            <span className="font-medium">Visitors</span> are people who allowed an id. Others visit too, but can&apos;t be told apart.
          </li>
          <li>
            <span className="font-medium">Credit</span> goes to the last visit that wasn&apos;t direct in the 30 days before, or to the first.
          </li>
          {p.other.length > 0 && (
            <li>
              <span className="font-medium">Not in sales:</span> {p.other.map((o) => `${plural(o.orders, "order")} in ${o.currency}`).join(", ")}.
            </li>
          )}
          <li className="text-muted-foreground">Ad platforms count views too, over their own days, so their numbers will differ.</li>
        </ul>
      </PopoverContent>
    </Popover>
  );
}
