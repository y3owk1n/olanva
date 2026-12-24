import { CircleHelp, Link2, Megaphone } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { PageHeader } from "@/app/shell";
import { Ads, ConnectAds } from "@/components/ads";
import { BuyerWorth } from "@/components/buyer-worth";
import { Card } from "@/components/card";
import { ClientLinks } from "@/components/client-links";
import { Closer } from "@/components/closer";
import { ComeBack } from "@/components/come-back";
import { CreditPicker } from "@/components/credit-picker";
import { CurrencyNote } from "@/components/currency-note";
import { Goals, SetGoals } from "@/components/goals";
import { HowTheyHeard } from "@/components/heard";
import { HereNow } from "@/components/here-now";
import type { Asked } from "@/components/inside-campaign";
import { AlsoSells, SidePicker } from "@/components/kind-picker";
import { Narrowed } from "@/components/narrowed";
import { AddNote } from "@/components/notes";
import { NothingYet } from "@/components/nothing-yet";
import { Numbers, Ranked } from "@/components/numbers";
import { Pipeline } from "@/components/pipeline";
import { RangePicker } from "@/components/range-picker";
import { ShareNumbers } from "@/components/share-numbers";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { WeeklySummary } from "@/components/weekly-summary";
import { examplePerformance } from "@/lib/example";
import { count, plural } from "@/lib/format";
import {
  FACTS,
  type Fact,
  type Model,
  type Note,
  type Performance,
  money,
  percent,
  productName,
  share,
  spanOf,
  useHelped,
  useNotes,
  usePerformance,
  useRange,
  whatChanged,
} from "@/lib/insights";
import { cn } from "@/lib/utils";
import { Failed, can, useWorkspace } from "@/lib/workspace";
import { lost } from "@/lib/missing";

// B246, B247: how sales are doing and where they come from.
export function PerformancePage() {
  const { ws } = useWorkspace();
  const { days, model, view, only, narrow, set, year } = useRange();
  const q = usePerformance(days, model, view, only, year);
  const narrowed = Object.keys(only).length > 0;
  const helped = useHelped(days, model, view, only);
  const notes = useNotes(q.data?.from).data ?? [];
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  const p = q.data;
  return (
    <>
      <PageHeader title="Performance" lede={(p && whatChanged(p)) ?? "How it's going, and what brought it."}>
        {p && <SidePicker views={p.views} side={view} onChange={(v) => set({ side: v === "leads" ? v : null })} />}
        <RangePicker
          days={days}
          onChange={(d) => set({ days: d })}
          against={p?.year || year ? { year, onChange: (y) => set({ against: y ? "year" : null }) } : undefined}
        />
        {!ws.shared && <WeeklySummary />}
        {p && (p.totals.visitors > 0 || p.totals.orders > 0) && <ShareNumbers p={p} />}
        {!ws.shared && can(ws, "edit") && <ClientLinks />}
      </PageHeader>
      {p && (
        <p className="-mt-4 mb-6 hidden text-sm text-muted-foreground print:block">
          {ws.name}, {p.kind === "leads" ? "leads" : "sales"}, {spanOf(p)}, as of{" "}
          {new Date().toLocaleDateString("en", { dateStyle: "long" })}
        </p>
      )}
      <div className="-mt-2 mb-5 flex flex-wrap items-center gap-x-5 gap-y-2 empty:hidden">
        <HereNow />
        <Narrowed
          only={only}
          narrow={narrow}
          pick={(o) => set(Object.fromEntries((Object.keys(FACTS) as Fact[]).map((f) => [`only.${f}`, o[f] ?? null])))}
        />
      </div>
      {p && !narrowed && <AlsoSells also={p.also} />}
      {p && <CurrencyNote p={p} />}
      {p && !narrowed && <Goals view={p.kind} />}
      {!p ? (
        <div className="grid gap-6">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : !p.totals.visitors && !p.totals.orders && narrowed ? (
        <p className="rounded-xl border border-dashed px-5 py-10 text-center text-muted-foreground">
          Nobody came that way in {spanOf(p)}. Take a filter off, or look at a longer time.
        </p>
      ) : !p.totals.visitors && !p.totals.orders ? (
        <NothingYet
          title={`Nothing in ${spanOf(p)}`}
          page="Performance"
          example={<Report p={examplePerformance(p.kind, p.currency)} model="last" onModel={() => {}} />}
        >
          Sales and visitors show up here as soon as your site sends events.
        </NothingYet>
      ) : (
        <Report
          p={p}
          model={model}
          faded={q.isPlaceholderData}
          onModel={(m) => set({ credit: m === "first" ? m : null })}
          narrow={narrow}
          helped={helped.data}
          notes={notes}
          inside={ws.shared ? undefined : { days, model }}
          beside={
            p.kind === "shop" && (
              <>
                <ComeBack days={days} model={model} only={only} />
                {!narrowed && <BuyerWorth model={model} />}
              </>
            )
          }
        >
          <HowTheyHeard p={p} days={days} model={model} view={view} only={only} />
          <Closer sites={p.sites} days={days} model={model} view={view} only={only} narrow={narrow} />
        </Report>
      )}
    </>
  );
}

// The numbers as drawn, for real ones and for the example.
function Report({
  p,
  model,
  faded = false,
  onModel,
  narrow,
  helped,
  notes,
  beside,
  inside,
  children,
}: {
  helped?: Helped | undefined;
  p: Performance;
  model: Model;
  faded?: boolean;
  onModel: (m: Model) => void;
  narrow?: (f: Fact, v: string) => void;
  notes?: Note[];
  beside?: ReactNode;
  inside?: Asked | undefined;
  children?: ReactNode;
}) {
  const { ws } = useWorkspace();
  const campaigns = p.campaigns.filter((x) => x.orders || x.won);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <Numbers
        p={p}
        faded={faded}
        notes={notes ?? []}
        footer={
          <>
            {notes && <AddNote />}
            {notes && !ws.shared && <SetGoals asked />}
            <HowCounted p={p} />
          </>
        }
      />
      {p.spend ? (
        <Card title="What your ads gave back" action={<AdCosts />}>
          <Ads p={p} inside={inside} />
        </Card>
      ) : (
        !ws.shared && !p.only && p.channels.some((c) => /^(Paid|Display)/.test(c.channel)) && <ConnectAds />
      )}
      <div
        className={cn(
          "grid items-start gap-6 transition-opacity duration-200 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] print:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]",
          faded && "opacity-60",
        )}
      >
        <div className={cn("grid gap-6", p.kind === "leads" && "lg:col-span-2 print:col-span-2")}>
          <Channels p={p} model={model} onModel={onModel} helped={helped} {...(narrow && { narrow })} />
          {campaigns.length === 0 ? (
            <Card title="Campaigns" action={<MakeLink />}>
              <p className="text-muted-foreground">
                No campaign has brought {p.kind === "leads" ? "a lead" : "an order"} yet. Tag the links you share, and
                each one shows up here with what it brought.
              </p>
            </Card>
          ) : (
            <Card title="Campaigns" action={<MakeLink />}>
              <Ranked
                label="Campaigns"
                {...(narrow && { onPick: (_, r) => narrow("campaign", r.name) })}
                rows={campaigns.slice(0, 5).map((x) => ({
                  key: `${x.channel} ${x.campaign}`,
                  name: x.campaign,
                  size: x.sales || x.orders,
                  value: worth(p, x),
                  note:
                    p.kind === "leads"
                      ? `${x.channel}, ${plural(x.orders, "lead")}${x.won ? `, ${x.won} won` : ""}`
                      : `${x.channel}, ${plural(x.visitors, "visitor")}`,
                }))}
              />
            </Card>
          )}
        </div>
        {(p.products.length > 0 || p.kind === "shop") && (
          <div className="grid gap-6">
            {p.products.length > 0 && (
              <Card title="What sold best">
                <Ranked
                  label="Best sellers"
                  rows={p.products.map((x) => ({
                    key: x.id,
                    name: productName(x),
                    size: x.sales || x.units,
                    value: x.sales ? money(x.sales, p.currency) : count(x.units),
                    ...(x.sales && { note: `${count(x.units)} sold` }),
                  }))}
                />
              </Card>
            )}
            {beside}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

// Someone with a client's link has no other page to go to.
const Inside = ({ children }: { children: ReactNode }) => (useWorkspace().ws.shared ? null : children);

const AdCosts = () => (
  <Inside>
    <Button asChild variant="outline" size="sm" className="print:hidden">
      <Link to="../spend" relative="path">
        <Megaphone /> Ad costs
      </Link>
    </Button>
  </Inside>
);

const MakeLink = () => (
  <Inside>
    <Button asChild variant="outline" size="sm" className="print:hidden">
      <Link to="../links" relative="path">
        <Link2 /> Make a link
      </Link>
    </Button>
  </Inside>
);

// What a channel brought: money where there is some, else how many.
const worth = (p: Performance, x: { sales: number; orders: number }) =>
  p.totals.sales ? money(x.sales, p.currency) : count(x.orders);

type Helped = { of: number; rows: { channel: string; sales: number }[] };

function Channels({
  p,
  model,
  onModel,
  helped,
  narrow,
}: {
  helped: Helped | undefined;
  p: Performance;
  model: Model;
  onModel: (m: Model) => void;
  narrow?: (f: Fact, v: string) => void;
}) {
  if (p.kind === "leads")
    return (
      <Card
        title="Which channels bring leads that close"
        lede="Each sale counts for what brought the person before they became a lead."
        action={<CreditPicker model={model} onChange={onModel} />}
      >
        <Pipeline p={p} helped={helped?.rows ?? []} />
      </Card>
    );
  // B350: a visit on the way to an order that another channel got the credit for.
  const also = (channel: string) => {
    const n = helped?.rows.find((x) => x.channel === channel)?.sales;
    return n ? `. Also helped ${count(n)} more` : "";
  };
  return (
    <Card title="What brought your sales" action={<CreditPicker model={model} onChange={onModel} />}>
      <Ranked
        label="Channels"
        {...(narrow && { onPick: (key) => narrow("channel", key) })}
        rows={p.channels.map((c) => ({
          key: c.channel,
          name: c.channel,
          size: p.totals.sales ? c.sales : c.orders,
          value: worth(p, c),
          quiet: c.channel === "Not known",
          note:
            c.channel === "Not known"
              ? `${plural(c.orders, "order")} from people who allowed no id, or never came to the site`
              : `${plural(c.orders, "order")} from ${plural(c.visitors, "visitor")}${c.visitors && c.orders <= c.visitors ? `, ${percent(share(c.orders, c.visitors))}` : ""}${also(c.channel)}`,
        }))}
      />
    </Card>
  );
}

function HowCounted({ p }: { p: Performance }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <CircleHelp className="size-3.5" /> How this is counted
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label="How this is counted" align="end" className="w-80 text-sm">
        <ul className="grid gap-3">
          <li>
            <span className="font-medium">Each {p.kind === "leads" ? "lead and sale" : "order"} counts once</span>, even
            when your site and your server both send it.{" "}
            {p.kind === "leads"
              ? "Revenue is what your CRM says a won deal is worth."
              : p.refunds.count > 0
                ? `${plural(p.refunds.count, "refund")} came off sales, on the day the money went back and from the channel that brought the order.`
                : "Refunds come off sales on the day the money goes back."}
          </li>
          <li>
            <span className="font-medium">Visitors</span> are people who allowed an id. Others visit too, but can&apos;t
            be told apart.
          </li>
          <li>
            <span className="font-medium">Also helped</span> counts orders where a channel brought them once before, and
            another got the credit. One order can have several, so these don&apos;t add up.
          </li>
          <li>
            <span className="font-medium">Credit</span> goes to the last visit that wasn&apos;t direct in the{" "}
            {p.kind === "leads" ? "90 days before they became a lead" : "30 days before"}, or to the first.
          </li>
          {p.currency && p.paid.some((x) => x.currency !== p.currency && x.value !== null) && (
            <li>
              <span className="font-medium">All in {p.currency}.</span> Includes{" "}
              {new Intl.ListFormat("en").format(
                p.paid
                  .filter((x) => x.currency !== p.currency && x.value !== null)
                  .map((x) => money(x.amount, x.currency)),
              )}
              , each changed at the last rate before its day.
            </li>
          )}
          {p.blank > 0 && (
            <li>
              <span className="font-medium">{plural(p.blank, p.kind === "leads" ? "sale" : "order")}</span> came with no
              amount, so {p.blank === 1 ? "it adds" : "they add"} nothing to sales.
            </li>
          )}
          <li className="text-muted-foreground">
            Ad platforms count views too, over their own days, so their numbers will differ.
          </li>
        </ul>
      </PopoverContent>
    </Popover>
  );
}
