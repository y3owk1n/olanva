import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Building2, ChevronDown, Search } from "lucide-react";
import { PageHeader } from "@/app/shell";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ago, count, plural } from "@/lib/format";
import { money, useColleagues, useCompanies, useRange, type Company } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { Failed, FailedPart } from "@/lib/workspace";
import { RangePicker } from "@/components/range-picker";
import { Face } from "@/components/face";
import { lost } from "@/lib/missing";

const STAGE: Record<NonNullable<Company["stage"]>, { label: string; tone: string }> = {
  lead: { label: "Lead", tone: "bg-flow/12 text-foreground" },
  qualified: { label: "Qualified", tone: "bg-flow/30 text-foreground" },
  won: { label: "Customer", tone: "bg-flow text-flow-foreground" },
};

// B252: the companies behind the people, and how warm each one is.
export function CompaniesPage() {
  const { days, set } = useRange("90");
  // The command menu sends people here with a company named.
  const [text, setText] = useState(() => new URLSearchParams(location.search).get("q") ?? "");
  const [stage, setStage] = useState("all");
  // The server looks, once they stop typing, as the list has only some of the companies and their people.
  const [asked, setAsked] = useState(text.trim());
  useEffect(() => {
    const t = setTimeout(() => setAsked(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  const q = useCompanies(days, asked, stage);
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  const shown = q.data?.companies ?? [];
  const found = q.data?.found ?? 0;
  return (
    <>
      <PageHeader title="Companies" lede="Who's looking at you, by where they work.">
        <RangePicker days={days} onChange={(d) => set({ days: d })} />
      </PageHeader>
      {!q.data ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : found === 0 && !asked && !text.trim() && !q.isPlaceholderData ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Building2 />
            </EmptyMedia>
            <EmptyTitle>No companies yet</EmptyTitle>
            <EmptyDescription>
              A company shows up when someone gives a work email or names it, on a form or in your CRM. Olanva never
              guesses from an address.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <InputGroup className="basis-64 bg-card max-sm:basis-full sm:max-w-72">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="Find a company or person"
                placeholder="Find a company or person"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </InputGroup>
            <ToggleGroup
              type="single"
              spacing={1}
              value={stage}
              onValueChange={(v) => setStage(v || "all")}
              aria-label="Stage"
              className="flex-wrap"
            >
              {Object.entries({ all: "All", lead: "Leads", qualified: "Qualified", won: "Customers" })
                .map(([k, l]) => [k, l, k === "all" ? found : q.data.stages[k as keyof typeof q.data.stages]] as const)
                .filter(([k, , n]) => k === "all" || k === "won" || n > 0 || k === stage)
                .map(([k, l, n]) => (
                  <ToggleGroupItem key={k} value={k} className="rounded-md px-3">
                    {l} <span className="text-muted-foreground">{count(n)}</span>
                  </ToggleGroupItem>
                ))}
            </ToggleGroup>
          </div>
          {shown.length === 0 ? (
            <p className="rounded-xl border bg-card px-5 py-8 text-center text-muted-foreground">No company matches.</p>
          ) : (
            <ul
              aria-label="Companies"
              className={cn(
                "divide-y rounded-xl border bg-card transition-opacity duration-200",
                q.isPlaceholderData && "opacity-60",
              )}
            >
              {shown.map((c) => (
                <Row key={c.key} c={c} days={days} />
              ))}
            </ul>
          )}
          {q.data.total > shown.length && (
            <p className="mt-3 text-sm text-muted-foreground">
              The {shown.length} here most lately, of {count(q.data.total)}. Search finds the rest.
            </p>
          )}
        </>
      )}
    </>
  );
}

function Row({ c, days }: { c: Company; days: string }) {
  const [open, setOpen] = useState(false);
  const rest = useColleagues(days, c, open);
  const people = rest.data ?? c.people;
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="group grid w-full items-center gap-x-6 gap-y-3 px-5 py-4 text-left outline-none hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset md:grid-cols-[minmax(0,1.4fr)_8rem_minmax(0,1.2fr)_8.5rem_1rem]">
          <span className="flex min-w-0 items-center gap-3.5">
            <span
              aria-hidden
              className="grid size-10 shrink-0 place-items-center rounded-lg bg-secondary font-semibold"
            >
              {c.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0">
              <span className="block truncate font-semibold">{c.name}</span>
              <span className="block truncate text-sm text-muted-foreground">
                {plural(c.known, "person", "people")}
                {c.lastSeenAt && `, last here ${ago(c.lastSeenAt)}`}
              </span>
            </span>
          </span>
          <Line days={c.days} visits={c.visits} />
          <span className="min-w-0 text-sm">
            {c.pages.length > 0 && (
              <>
                <span className="text-muted-foreground">Opened </span>
                {c.pages.join(", ")}
              </>
            )}
          </span>
          <span className="flex items-center gap-2 md:justify-end">
            {c.value > 0 && <span className="font-semibold">{money(c.value, c.currency)}</span>}
            {c.stage && <Badge className={STAGE[c.stage].tone}>{STAGE[c.stage].label}</Badge>}
          </span>
          <ChevronDown
            className="size-4 text-muted-foreground transition-transform duration-150 ease-out group-data-[state=open]:rotate-180 max-md:hidden"
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul
            aria-label={`People at ${c.name}`}
            className="grid gap-1 px-5 pb-4 sm:grid-cols-2 lg:grid-cols-3 md:pl-[4.75rem]"
          >
            {people.map((p) => (
              <li key={p.id}>
                <Link
                  to={`../profiles/${p.id}`}
                  relative="path"
                  className="flex items-center gap-3 rounded-md px-2 py-2 outline-none hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <Face name={p.name ?? p.email ?? "Someone"} className="size-8 text-xs" />
                  <span className="min-w-0 text-sm">
                    <span className="block truncate font-medium">{p.name ?? p.email ?? "Someone"}</span>
                    <span className="block truncate text-muted-foreground">
                      {p.lastSeenAt ? `Here ${ago(p.lastSeenAt)}` : "Not here lately"}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {c.known > people.length && (
            <p className="px-5 pb-4 text-sm text-muted-foreground md:pl-[4.75rem]">
              {lost(rest) ? (
                <FailedPart error={rest.error}>The others couldn&apos;t be read just now</FailedPart>
              ) : rest.data ? (
                `The ${people.length} here most lately, of ${count(c.known)}.`
              ) : (
                <Skeleton className="h-5 w-48" />
              )}
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

// Their visits over the time shown, in at most 30 bars.
function Line({ days, visits }: { days: number[]; visits: number }) {
  const per = Math.ceil(days.length / 30);
  const bars = Array.from({ length: Math.ceil(days.length / per) }, (_, i) =>
    days.slice(i * per, (i + 1) * per).reduce((n, d) => n + d, 0),
  );
  const top = Math.max(1, ...bars);
  return (
    <span className="grid gap-1" title={plural(visits, "visit")}>
      <span aria-hidden className="flex h-7 items-end gap-px">
        {bars.map((n, i) => (
          <span
            key={i}
            className={cn("flex-1 rounded-t-[1px]", n ? "bg-flow" : "bg-border")}
            style={{ height: n ? `${Math.max(25, (n / top) * 100)}%` : "1px" }}
          />
        ))}
      </span>
      <span className="text-xs text-muted-foreground">{plural(visits, "visit")}</span>
    </span>
  );
}
