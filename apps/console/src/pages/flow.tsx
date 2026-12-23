import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { ArrowRight, BellRing, Check, CircleAlert, Plus, RotateCcw, Split } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { call, type Destination } from "@/lib/api";
import { CALLS, count, keyLabel } from "@/lib/format";
import { heldWords, legOf, SPANS, useReach, type Leg } from "@/lib/reach";
import { means, send } from "@/lib/tracking";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";
import { KindIcon } from "@/components/tool-icon";
import { useCatalogue } from "@/lib/tools";

// B263: every event against every tool, with how many got there and why the rest didn't.
export function FlowPage() {
  const { ws } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const days = (params.get("days") ?? "7") in SPANS ? (params.get("days") ?? "7") : "7";
  const draft = useDraft();
  const reach = useReach(days);
  const catalogue = useCatalogue();
  const failed = draft.error ?? reach.error ?? catalogue.error;
  if (failed)
    return (
      <Failed error={failed} retry={() => void Promise.all([draft.refetch(), reach.refetch(), catalogue.refetch()])} />
    );
  const set = (changes: Record<string, string | null>) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        for (const [k, v] of Object.entries(changes)) v === null ? next.delete(k) : next.set(k, v);
        return next;
      },
      { replace: true },
    );
  const header = (
    <PageHeader title="What goes where" lede="Every event that came in, and whether each tool got it.">
      <Tabs value={days} onValueChange={(d) => set({ days: d })}>
        <TabsList aria-label="Time to show">
          {Object.entries(SPANS).map(([k, label]) => (
            <TabsTrigger key={k} value={k}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Button asChild variant="outline">
        <Link to="../health#alerts" relative="path">
          <BellRing /> Get told when one fails
        </Link>
      </Button>
    </PageHeader>
  );
  if (!draft.data || !reach.data || !catalogue.data)
    return (
      <>
        {header}
        <Skeleton className="h-96 rounded-xl" />
      </>
    );

  const d = draft.data;
  const tools = Object.entries(d.config.destinations)
    .flatMap(([key, x]) => {
      const module = catalogue.data.find((m) => m.name === x.module);
      // One that syncs audiences takes no events.
      return module && x.enabled && !(module.audience && !module.events) ? [{ key, module }] : [];
    })
    .sort((a, b) => a.key.localeCompare(b.key));
  const came = new Map(reach.data.events.map((e) => [e.name, e.count]));
  // What came in, busiest first, then what is on the list and hasn't.
  const events = [
    ...reach.data.events.map((e) => e.name),
    ...Object.keys(d.config.plan)
      .filter((n) => n !== "*" && !came.has(n))
      .sort(),
  ];
  const leg = (event: string, t: (typeof tools)[number]) => legOf(event, t.key, d, t.module, reach.data);
  const event = params.get("event");
  const to = tools.find((t) => t.key === params.get("to"));
  const open = event && to ? leg(event, to) : undefined;

  if (!tools.length || !events.length)
    return (
      <>
        {header}
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Split />
            </EmptyMedia>
            <EmptyTitle>{tools.length ? "Nothing has come in yet" : "No tool to send to yet"}</EmptyTitle>
            <EmptyDescription>
              {tools.length
                ? "Track something, and this shows which tools get it."
                : "Add one, such as Meta or Google Analytics, and this shows what it gets."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild>
              <Link to={tools.length ? "../tracking" : "../destinations"} relative="path">
                {tools.length ? "Open Tracking" : "Add a tool"}
              </Link>
            </Button>
          </EmptyContent>
        </Empty>
      </>
    );

  return (
    <>
      {header}
      <Verdict
        legs={events.flatMap((e) => tools.map((t) => leg(e, t)))}
        days={days}
        onOpen={(l) => set({ event: l.event, to: l.key })}
      />
      <div
        className={cn(
          "overflow-hidden rounded-xl border bg-card transition-opacity duration-200",
          reach.isPlaceholderData && "opacity-60",
        )}
      >
        <Table aria-label="What goes where">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="sticky left-0 z-10 h-auto min-w-44 bg-card px-5 py-3 align-bottom">
                What came in
              </TableHead>
              {tools.map((t) => (
                <TableHead key={t.key} className="h-auto min-w-36 px-3 py-3 align-bottom">
                  <Link
                    to={`../destinations/${t.key}`}
                    relative="path"
                    className="flex items-center gap-2 rounded-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <KindIcon module={t.module} className="size-7" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{t.module.title}</span>
                      {tools.filter((x) => x.module.name === t.module.name).length > 1 && (
                        <span className="block truncate text-xs font-normal text-muted-foreground">{t.key}</span>
                      )}
                    </span>
                  </Link>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((e) => (
              <TableRow key={e} className="hover:bg-transparent">
                <TableHead scope="row" className="sticky left-0 z-10 h-auto bg-card px-5 py-3">
                  {e in CALLS ? (
                    <span className="block font-medium text-foreground">{keyLabel(e)}</span>
                  ) : (
                    <Link
                      to={`../tracking/${encodeURIComponent(e)}`}
                      relative="path"
                      className="block font-medium text-foreground underline-offset-4 hover:underline"
                    >
                      {e}
                    </Link>
                  )}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {came.has(e) ? `${count(came.get(e)!)} came in` : "None came in"}
                  </span>
                </TableHead>
                {tools.map((t) => (
                  <TableCell key={t.key} className="p-1.5">
                    <Got leg={leg(e, t)} onOpen={() => set({ event: e, to: t.key })} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul
        aria-label="What the colours mean"
        className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground"
      >
        {[
          ["bg-flow", "Got there"],
          ["bg-fault", "Refused or failed"],
          ["bg-caution", "On its way"],
          ["bg-muted-foreground/30", "Held back, such as no consent"],
        ].map(([tone, label]) => (
          <li key={label} className="flex items-center gap-1.5">
            <span className={cn("size-2.5 rounded-xs", tone)} aria-hidden /> {label}
          </li>
        ))}
      </ul>
      <Sheet open={!!open} onOpenChange={(o) => !o && set({ event: null, to: null })}>
        <SheetContent className="w-full gap-0 overflow-y-auto ease-out data-[state=closed]:duration-200 data-[state=open]:duration-300 sm:max-w-md">
          {open && <About leg={open} days={days} edit={can(ws, "edit")} />}
        </SheetContent>
      </Sheet>
    </>
  );
}

const heldOf = (l: Leg) => l.cell?.held.reduce((n, h) => n + h.n, 0) ?? 0;

// Whether anything needs a look, in a sentence, with the worst first.
function Verdict({ legs, days, onOpen }: { legs: Leg[]; days: string; onOpen: (l: Leg) => void }) {
  const bad = legs.filter((l) => l.cell?.failed).sort((a, b) => b.cell!.failed - a.cell!.failed);
  // Sent on paper, yet every one was held back, which is mostly a consent banner that isn't connected.
  const stuck = legs.filter(
    (l) =>
      l.to.as &&
      !l.soon &&
      l.cell &&
      !l.cell.sent &&
      !l.cell.failed &&
      !l.cell.waiting &&
      !l.cell.unsure &&
      heldOf(l) > 0,
  );
  const unloaded = [...new Map(legs.filter((l) => l.batch?.error).map((l) => [l.key, l])).values()];
  const nowhere = [...new Set(legs.filter((l) => l.came).map((l) => l.event))].filter(
    (e) => !(e in CALLS) && legs.filter((l) => l.event === e).every((l) => !l.to.as || l.to.batch),
  );
  const span = SPANS[days as keyof typeof SPANS];
  if (!bad.length && !stuck.length && !unloaded.length && !nowhere.length)
    return (
      <p className="mb-6 flex items-center gap-3 rounded-xl border border-flow/30 bg-flow-soft px-5 py-4 text-lg font-medium">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-flow text-flow-foreground">
          <Check className="size-4" strokeWidth={3} aria-hidden />
        </span>
        Everything you chose to send in the last {span} is getting there.
      </p>
    );
  return (
    <ul
      aria-label="Needs a look"
      className="mb-6 divide-y overflow-hidden rounded-xl border border-caution/40 bg-caution-soft"
    >
      {bad.slice(0, 3).map((l) => (
        <li key={`${l.event} ${l.key}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
          <CircleAlert className="size-5 shrink-0 text-fault" aria-hidden />
          <p className="min-w-0 flex-1 basis-64">
            <span className="font-semibold">
              {l.module.title} didn&apos;t take {count(l.cell!.failed)} of {count(l.came)} {keyLabel(l.event)}.
            </span>
            {l.cell!.problem?.message && (
              <span className="block truncate text-sm text-muted-foreground">{l.cell!.problem.message}</span>
            )}
          </p>
          <Button variant="outline" size="sm" className="bg-card" onClick={() => onOpen(l)}>
            See why
          </Button>
        </li>
      ))}
      {unloaded.map((l) => (
        <li key={l.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
          <CircleAlert className="size-5 shrink-0 text-fault" aria-hidden />
          <p className="min-w-0 flex-1 basis-64">
            <span className="font-semibold">{l.module.title} couldn&apos;t load the last batch.</span>{" "}
            <span className="block truncate text-sm text-muted-foreground">{l.batch!.error}</span>
          </p>
          <Button variant="outline" size="sm" className="bg-card" onClick={() => onOpen(l)}>
            See why
          </Button>
        </li>
      ))}
      {stuck.slice(0, 3).map((l) => (
        <li key={`${l.event} ${l.key}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
          <CircleAlert className="size-5 shrink-0 text-caution" aria-hidden />
          <p className="min-w-0 flex-1 basis-64">
            <span className="font-semibold">
              {l.module.title} got none of {count(l.came)} {keyLabel(l.event)}.
            </span>
            <span className="block text-sm text-muted-foreground">
              All held back, mostly because {heldWords([...l.cell!.held].sort((a, b) => b.n - a.n)[0]!)}.
            </span>
          </p>
          <Button variant="outline" size="sm" className="bg-card" onClick={() => onOpen(l)}>
            See why
          </Button>
        </li>
      ))}
      {nowhere.length > 0 && (
        <li className="flex items-center gap-4 px-5 py-3.5">
          <CircleAlert className="size-5 shrink-0 text-caution" aria-hidden />
          <p>
            <span className="font-semibold">
              {nowhere.slice(0, 3).join(", ")}
              {nowhere.length > 3 && ` and ${nowhere.length - 3} more`}
            </span>{" "}
            {nowhere.length === 1 ? "goes" : "go"} to no tool. Pick a square below to send{" "}
            {nowhere.length === 1 ? "it" : "them"} on.
          </p>
        </li>
      )}
    </ul>
  );
}

// One square: how many got there, over a bar of what became of all that came in.
function Got({ leg: l, onOpen }: { leg: Leg; onOpen: () => void }) {
  const x = l.cell;
  const held = heldOf(l);
  const total = x ? x.sent + x.failed + x.waiting + x.unsure + held : 0;
  let body: ReactNode;
  let says: string;
  if (!l.to.as) {
    says = l.to.why === "unknown" ? "No match" : "Not sent";
    body = (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        {says}
        <Plus
          className="size-3.5 opacity-0 transition-opacity duration-150 group-hover/got:opacity-100 group-focus-visible/got:opacity-100"
          aria-hidden
        />
      </span>
    );
  } else if (l.to.batch) {
    says = l.batch?.error ? "Can't load" : "In batches";
    body = <span className={l.batch?.error ? "font-medium text-fault" : "text-muted-foreground"}>{says}</span>;
  } else if (!total) {
    says = l.soon ? "Once published" : l.came ? "Not yet" : "Ready";
    body = <span className={l.soon ? "text-draft" : "text-muted-foreground"}>{says}</span>;
  } else {
    says = `${count(x!.sent)} got there${x!.failed ? `, ${count(x!.failed)} failed` : ""}`;
    body = (
      <>
        <span className="flex items-baseline gap-1.5">
          <span
            className={cn("text-base leading-none font-semibold tabular-nums", !x!.sent && "text-muted-foreground")}
          >
            {count(x!.sent)}
          </span>
          {x!.failed > 0 && <span className="text-xs font-medium text-fault">{count(x!.failed)} failed</span>}
        </span>
        <Bar parts={[x!.sent, x!.failed, x!.waiting, held + x!.unsure]} />
      </>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${keyLabel(l.event)} to ${l.module.title}, ${says}`}
      className="group/got grid h-14 w-full content-center gap-2 rounded-md px-2.5 text-left text-sm transition-colors duration-150 outline-none hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {body}
    </button>
  );
}

const TONES = ["bg-flow", "bg-fault", "bg-caution", "bg-muted-foreground/30"];
function Bar({ parts, tall = false }: { parts: number[]; tall?: boolean }) {
  return (
    <span aria-hidden className={cn("flex w-full gap-0.5 overflow-hidden rounded-full", tall ? "h-3" : "h-1.5")}>
      {parts.map(
        (n, i) =>
          n > 0 && (
            <span
              key={i}
              className={cn("min-w-1 transition-[flex-grow] duration-500 ease-out", TONES[i])}
              style={{ flexGrow: n, flexBasis: 0 }}
            />
          ),
      )}
    </span>
  );
}

// Everything about one event and one tool, and the switch between them.
function About({ leg: l, days, edit }: { leg: Leg; days: string; edit: boolean }) {
  const { path } = useWorkspace();
  const draft = useDraft();
  const again = useMutation({
    mutationFn: () => call("POST", `${path}/replays`, { destinations: [l.key], mode: "dead" }),
    onSuccess: () => toast.success(`Sending ${l.module.title}'s failed ones again. Watch them land here.`),
    onError: showError,
  });
  const change = (fn: (d: Destination) => void) =>
    draft.save.mutate((cfg) => {
      fn(cfg.destinations[l.key]!);
      return cfg;
    });
  const x = l.cell;
  const held = heldOf(l);
  const name = keyLabel(l.event);
  const title = l.module.title;
  const total = x ? x.sent + x.failed + x.waiting + x.unsure + held : 0;
  return (
    <>
      <SheetHeader className="gap-2 px-6 pt-7 pb-5">
        <SheetTitle className="flex flex-wrap items-center gap-x-2 pr-8 text-xl leading-snug">
          {name} <ArrowRight className="size-5 text-muted-foreground" aria-label="to" /> {title}
        </SheetTitle>
        <SheetDescription>{means(l.event) ?? `${name}, as it reaches ${title}.`}</SheetDescription>
      </SheetHeader>
      <div className="grid gap-6 px-6 pb-8">
        {l.to.batch ? (
          <p className="rounded-lg border px-4 py-3.5">
            {l.batch?.error ? (
              <>
                <span className="font-medium text-fault">The last load failed.</span> {l.batch.error}
              </>
            ) : (
              <>{title} gets every event its consent allows, in batches each hour. There is nothing to switch on.</>
            )}
          </p>
        ) : (
          <div className="grid gap-4 rounded-lg border px-4 py-3.5">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="send" className="grid gap-0.5 text-base">
                Send it to {title}
                <span className="text-sm font-normal text-muted-foreground">
                  {l.soon
                    ? "Changes go live when you publish"
                    : l.to.as
                      ? l.event in CALLS
                        ? "As a page view"
                        : l.to.as === l.event
                          ? "Under the same name"
                          : `As ${l.to.as}`
                      : "Not sent now"}
                </span>
              </Label>
              <Switch
                id="send"
                checked={!!l.to.as || l.to.why === "unknown"}
                disabled={!edit || draft.save.isPending}
                onCheckedChange={(on) => change((d) => send(d, l.module, l.event, on))}
              />
            </div>
            {l.module.names && (l.to.as || l.to.why === "unknown") && !(l.event in CALLS) && (
              <div className="grid gap-2 border-t pt-4">
                <Label htmlFor="as">
                  {l.to.why === "unknown"
                    ? `${title} has no event called ${name}. Send it as`
                    : `What ${title} should call it`}
                </Label>
                <Select
                  value={l.to.as ?? ""}
                  disabled={!edit}
                  onValueChange={(v) =>
                    change((d) => {
                      d.events ??= { "*": {} };
                      d.events[l.event] = { ...d.events[l.event], as: v };
                    })
                  }
                >
                  <SelectTrigger id="as" className="w-full">
                    <SelectValue placeholder="Pick one of its events" />
                  </SelectTrigger>
                  <SelectContent>
                    {l.module.names.map((n) => (
                      <SelectItem key={n} value={n}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        )}

        {!l.to.batch && l.came > 0 && (
          <section aria-label="What became of them" className="grid gap-4">
            <p className="text-lg leading-snug">
              <span className="font-semibold">{count(x?.sent ?? 0)}</span> of {count(l.came)} got there in the last{" "}
              {SPANS[days as keyof typeof SPANS]}.
            </p>
            {total > 0 && <Bar tall parts={[x!.sent, x!.failed, x!.waiting, held + x!.unsure]} />}
            <ul className="grid gap-3 text-sm">
              {x && x.failed > 0 && (
                <Became n={x.failed} tone="bg-fault" title={`${title} refused ${x.failed === 1 ? "it" : "them"}`}>
                  {x.problem?.message && (
                    <p className="mt-1 rounded-md bg-fault-soft px-3 py-2 break-words">{x.problem.message}</p>
                  )}
                  {x.problem?.fix && <p className="mt-1.5">{x.problem.fix}</p>}
                </Became>
              )}
              {x && x.waiting > 0 && (
                <Became n={x.waiting} tone="bg-caution" title="On the way">
                  <p>
                    {x.problem && !x.failed
                      ? `${title} didn't answer the first time${x.problem.message ? `, ${x.problem.message}` : ""}. Olanva keeps trying.`
                      : "Usually there within seconds."}
                  </p>
                </Became>
              )}
              {x?.held.map((h) => (
                <Became key={h.why} n={h.n} tone="bg-muted-foreground/30" title={`held back because ${heldWords(h)}`}>
                  {h.purposes && (
                    <p>
                      As it should be.{" "}
                      <Link to="../consent" relative="path" className="text-foreground underline underline-offset-4">
                        See what a yes lets through
                      </Link>
                    </p>
                  )}
                </Became>
              ))}
              {x && x.unsure > 0 && (
                <Became n={x.unsure} tone="bg-muted-foreground/30" title="The visitor's browser never confirmed">
                  <p>Often an ad blocker, or the page closed too soon. Sending from the server avoids both.</p>
                </Became>
              )}
              {l.earlier > 0 && (
                <Became
                  n={l.earlier}
                  tone="bg-border"
                  title={l.to.as && !l.soon ? "Came in before this was set up" : "Not sent"}
                >
                  {l.soon && l.to.as && <p>It starts with the next one after you publish.</p>}
                </Became>
              )}
            </ul>
          </section>
        )}

        <div className="flex flex-wrap gap-2 border-t pt-5">
          {edit && x && x.failed > 0 && (
            <Button disabled={again.isPending} onClick={() => again.mutate()}>
              <RotateCcw /> Try {title}&apos;s failed ones again
            </Button>
          )}
          {x?.problem && (
            <Button asChild variant="outline">
              <Link to={`../events/${encodeURIComponent(x.problem.eventId)}`} relative="path">
                See one, start to end
              </Link>
            </Button>
          )}
          <Button asChild variant="outline">
            <Link to={`../destinations/${l.key}`} relative="path">
              {l.module.testMode && !l.to.batch ? "Send a test" : `Open ${title}`}
            </Link>
          </Button>
        </div>
      </div>
    </>
  );
}

function Became({ n, tone, title, children }: { n: number; tone: string; title: string; children?: ReactNode }) {
  return (
    <li className="grid grid-cols-[0.625rem_minmax(0,1fr)] gap-x-3">
      <span className={cn("mt-1.5 size-2.5 rounded-xs", tone)} aria-hidden />
      <div className="text-muted-foreground">
        <p className="text-foreground">
          <span className="font-semibold tabular-nums">{count(n)}</span>{" "}
          {title.charAt(0).toLowerCase() + title.slice(1)}
        </p>
        {children}
      </div>
    </li>
  );
}
