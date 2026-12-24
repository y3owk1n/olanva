import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { SlidersHorizontal, UsersRound, X } from "lucide-react";
import { PageHeader } from "@/app/shell";
import { EventPicker } from "@/components/event-picker";
import { SidePicker } from "@/components/kind-picker";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { count, plural } from "@/lib/format";
import { exampleJourneys } from "@/lib/example";
import {
  spanOf,
  did,
  didInline,
  leak,
  leakLine,
  notYet,
  percent,
  share,
  useJourneys,
  useRange,
  type Journeys,
  type Model,
} from "@/lib/insights";
import { cn } from "@/lib/utils";
import { can, Failed, useWorkspace } from "@/lib/workspace";
import { Card } from "@/components/card";
import { CreditPicker } from "@/components/credit-picker";
import { NothingYet } from "@/components/nothing-yet";
import { RangePicker } from "@/components/range-picker";
import { lost } from "@/lib/missing";

// B248: the way from arriving to buying, and where people leave it.
export function JourneysPage() {
  const { ws } = useWorkspace();
  const { days, model, steps, view, set } = useRange(ws.kind === "leads" ? "90" : "30");
  const q = useJourneys(days, model, steps, view);
  const [channel, setChannel] = useState<string>();
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  const j = q.data;

  return (
    <>
      <PageHeader
        title="Journeys"
        lede={
          j?.kind === "leads"
            ? "How people get from a first visit to becoming a customer, and where they wait."
            : "How people get from arriving to buying, and where they leave."
        }
      >
        {j && (
          <SidePicker
            views={j.views}
            side={view}
            onChange={(v) => {
              setChannel(undefined);
              set({ side: v === "leads" ? v : null, step: null });
            }}
          />
        )}
        <RangePicker days={days} onChange={(d) => set({ days: d })} />
      </PageHeader>
      {!j ? (
        <Skeleton className="h-[32rem] rounded-xl" />
      ) : !j.reached[0] ? (
        <NothingYet
          title={`No visitors in ${spanOf(j)}`}
          page="Journeys"
          example={<Way j={exampleJourneys(j.kind)} model="last" usual onChannel={() => {}} set={() => {}} />}
        >
          Journeys draw themselves from your visitors, once they allow an id.
        </NothingYet>
      ) : (
        <Way
          j={j}
          model={model}
          usual={steps.length === 0}
          faded={q.isPlaceholderData}
          channel={channel}
          onChannel={setChannel}
          set={set}
        />
      )}
    </>
  );
}

// The way as drawn, for real people and for the example.
type WayProps = {
  j: Journeys;
  model: Model;
  usual: boolean;
  faded?: boolean;
  channel?: string | undefined;
  onChannel: (c: string | undefined) => void;
  set: ReturnType<typeof useRange>["set"];
};
function Way({ j, model, usual, faded = false, channel, onChannel, set }: WayProps) {
  const { ws } = useWorkspace();
  const on = j.channels.find((c) => c.channel === channel);
  const reached = on?.reached ?? j.reached;
  const most = leak(j.kind, reached, j.views.length > 1);
  const buys = j.took.reduce((n, t) => n + t.people, 0);
  return (
    <div className={cn("grid gap-6 transition-opacity duration-200", faded && "opacity-60")}>
      <section aria-label="From arriving to buying" className="rounded-xl border bg-card p-5 md:p-6">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <h2 className="max-w-[56ch] text-xl leading-snug font-semibold" aria-live="polite">
            {on
              ? `${count(reached.at(-1)!)} of ${plural(reached[0]!, "visitor")} from ${on.channel}`
              : `${count(reached.at(-1)!)} of ${plural(reached[0]!, "visitor")}`}{" "}
            made it to the end
            <span className="font-normal text-muted-foreground">, {percent(share(reached.at(-1)!, reached[0]!))}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <CreditPicker model={model} onChange={(m) => set({ credit: m === "first" ? m : null })} />
            <Steps steps={j.steps} usual={usual} onChange={(s) => set({ step: s })} />
          </div>
        </div>
        <Flow j={j} channel={on?.channel} worst={most?.step ?? -1} onChannel={onChannel} />
        {most && <Leak j={j} at={most} of={reached[most.step]!} channel={on?.channel} edit={can(ws, "edit")} />}
      </section>
      {j.kind === "leads" && j.pace.some((d) => d !== null) && (
        <Card title="How long each stage takes" lede="The usual time for people who took both steps.">
          <Pace j={j} />
        </Card>
      )}
      {buys > 0 && (
        <Card
          title={j.kind === "leads" ? "Visits before they get in touch" : "How many visits it takes"}
          lede={visitsLine(j, buys)}
        >
          <Visits took={j.took} total={buys} />
        </Card>
      )}
    </div>
  );
}

function visitsLine(j: Journeys, total: number): string {
  const first = share(j.took[0]!.people, total);
  const later = j.took.slice(1).filter((t) => t.people);
  const wait =
    later.reduce((n, t) => n + (t.days ?? 0) * t.people, 0) /
    Math.max(
      1,
      later.reduce((n, t) => n + t.people, 0),
    );
  if (!later.length) return `Everyone who made it did so on their first visit.`;
  return `${percent(first)} do it on their first visit. The rest take about ${plural(Math.max(1, Math.round(wait)), "day")} to come back and decide.`;
}

// The step most people stop at, in words, and something to do about it.
function Leak({
  j,
  at,
  of,
  channel,
  edit,
}: {
  j: Journeys;
  at: { step: number; left: number };
  of: number;
  channel: string | undefined;
  edit: boolean;
}) {
  const from = at.step ? j.steps[at.step - 1]! : null;
  const to = j.steps[at.step]!;
  const open = j.kind === "leads" && from;
  // Where a business sells both ways, more may leave at the first step, having come for its other side.
  const skipped = at.step > 0 && j.reached[0]! - j.reached[1]! > at.left;
  const name = open
    ? `${did(from)}, not ${notYet(to).replace("been ", "")} yet`
    : `${from ? did(from) : "Visited"}, didn't ${to === "Order Completed" ? "buy" : "go on"}`;
  return (
    <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg bg-caution-soft px-4 py-3.5">
      <p className="min-w-0 flex-1 basis-72">
        <span className="font-semibold">
          {open ? "Most wait here." : skipped ? "Once they're looking, most leave here." : "Most leave here."}
        </span>{" "}
        {leakLine(j.kind, j.steps, at, channel)} That&apos;s {percent(share(at.left, of))} of{" "}
        {from ? "those who did" : "visitors"}.
      </p>
      {from && edit && !channel && (
        <Button asChild variant="outline" className="bg-card">
          <Link
            to={`../audiences?${new URLSearchParams({ did: from, not: to, days: String(Math.min(j.days, 90)), name })}`}
            relative="path"
          >
            <UsersRound /> Make an audience of them
          </Link>
        </Button>
      )}
    </div>
  );
}

// Up to six steps, picked from what the site sends.
function Steps({
  steps,
  usual,
  onChange,
}: {
  steps: string[];
  usual: boolean;
  onChange: (s: string[] | null) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline">
          <SlidersHorizontal /> Steps
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Steps" align="end" className="grid w-80 gap-3">
        <p className="text-sm text-muted-foreground">What counts as each step, in order.</p>
        <ol className="grid gap-2">
          {steps.map((s, i) => (
            <li key={`${i} ${s}`} className="flex items-center gap-1">
              <EventPicker
                value={s}
                label={`Step ${i + 1}`}
                exclude={steps.filter((x) => x !== s)}
                onChange={(v) => onChange(steps.map((x, k) => (k === i ? v : x)))}
                className="min-w-0 flex-1"
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${s}`}
                disabled={steps.length === 1}
                onClick={() => onChange(steps.filter((_, k) => k !== i))}
              >
                <X />
              </Button>
            </li>
          ))}
        </ol>
        <div className="flex items-center justify-between gap-2">
          {steps.length < 6 ? (
            <EventPicker
              value=""
              label="Add a step"
              placeholder="Add a step"
              exclude={steps}
              onChange={(v) => onChange([...steps, v])}
            />
          ) : (
            <span />
          )}
          {!usual && (
            <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
              Use the usual steps
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const TOP = 64;
const PLOT = 240;
const NODE = 12;
const GAP = 10;
const LEFT = 168;

// Channels flow in on the left, thin at each step, and those who leave fall away below it.
// Pointing at a channel follows only its people.
function Flow({
  j,
  channel,
  worst,
  onChannel,
}: {
  j: Journeys;
  channel: string | undefined;
  worst: number;
  onChannel: (c: string | undefined) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<string>();
  const fade = useId();
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const lit = hover ?? channel;
  const total = j.reached[0]!;
  const shown = j.channels.find((c) => c.channel === lit)?.reached ?? j.reached;
  const labels = ["Visited", ...j.steps.map(did)];
  const wide = width >= 680;

  return (
    <div ref={box}>
      {width > 0 && (wide ? across() : down())}
      <div className="sr-only">
        <table>
          <caption>People who reached each step, by channel</caption>
          <thead>
            <tr>
              <th>Channel</th>
              {labels.map((l) => (
                <th key={l}>{l}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {j.channels.map((c) => (
              <tr key={c.channel}>
                <th scope="row">{c.channel}</th>
                {c.reached.map((n, i) => (
                  <td key={i}>{n}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  function across() {
    const k = PLOT / total;
    const last = labels.length - 1;
    const x = (i: number) => LEFT + 90 + (i * (width - LEFT - 90 - 60)) / last;
    // Channels stand apart on the left, and meet at the first step.
    const gaps = GAP * (j.channels.length - 1);
    let y = TOP - Math.min(gaps / 2, 24);
    const starts = j.channels.map((c) => {
      const h = Math.max(2, c.reached[0]! * k);
      const at = { y, h };
      y += Math.max(h, 22) + GAP;
      return at;
    });
    const height = Math.max(y, TOP + PLOT) + 56;
    const offsets = labels.map((_, i) => {
      let at = TOP;
      return j.channels.map((c) => {
        const o = at;
        at += c.reached[i]! * k;
        return o;
      });
    });
    const ribbon = (x1: number, y1: number, h1: number, x2: number, y2: number, h2: number) => {
      const m = (x1 + x2) / 2;
      return `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}V${y2 + h2}C${m} ${y2 + h2} ${m} ${y1 + h1} ${x1} ${y1 + h1}Z`;
    };
    const tone = () => cn("fill-flow transition-opacity duration-200", !lit ? "opacity-25" : "opacity-[0.07]");
    const at = j.channels.findIndex((c) => c.channel === lit);
    return (
      <div className="relative" style={{ height }}>
        <svg width={width} height={height} aria-hidden className="absolute inset-0 overflow-visible">
          <defs>
            {["flow", "caution"].map((t) => (
              <linearGradient key={t} id={`${fade}${t}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor={`var(--${t})`} stopOpacity={t === "flow" ? 0.22 : 0.5} />
                <stop offset="1" stopColor={`var(--${t})`} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          <g className="flow-in">
            {j.channels.map((c, ci) => (
              <g key={c.channel}>
                <rect
                  x={LEFT}
                  y={starts[ci]!.y}
                  width={NODE}
                  height={starts[ci]!.h}
                  rx={2}
                  className={cn("fill-flow transition-opacity duration-200", lit && lit !== c.channel && "opacity-25")}
                />
                <path
                  d={ribbon(LEFT + NODE, starts[ci]!.y, starts[ci]!.h, x(0), offsets[0]![ci]!, c.reached[0]! * k)}
                  className={tone()}
                />
                {j.steps.map((s, i) => {
                  const h = c.reached[i + 1]! * k;
                  return h ? (
                    <path
                      key={s}
                      d={ribbon(x(i) + NODE, offsets[i + 1]![ci]!, h, x(i + 1), offsets[i + 1]![ci]!, h)}
                      className={tone()}
                    />
                  ) : null;
                })}
              </g>
            ))}
            {/* A channel's own way through, from its place at one step to its place at the next. */}
            {at >= 0 && (
              <g className="fill-flow opacity-55">
                <path d={ribbon(LEFT + NODE, starts[at]!.y, starts[at]!.h, x(0), offsets[0]![at]!, shown[0]! * k)} />
                {j.steps.map((s, i) => {
                  const h = shown[i + 1]! * k;
                  return h ? (
                    <path key={s} d={ribbon(x(i) + NODE, offsets[i]![at]!, h, x(i + 1), offsets[i + 1]![at]!, h)} />
                  ) : null;
                })}
              </g>
            )}
            {j.steps.map((s, i) => {
              const from = shown[i]! * k;
              const kept = shown[i + 1]! * k;
              const h = from - kept;
              if (h <= 0) return null;
              const [x1, y1] = [x(i) + NODE, (at >= 0 ? offsets[i]![at]! : TOP) + kept];
              const w = Math.min(90, (x(i + 1) - x(i)) * 0.55);
              const fall = Math.max(46, height - 40 - y1 - h);
              return (
                <path
                  key={s}
                  d={`M${x1} ${y1}C${x1 + w * 0.7} ${y1} ${x1 + w} ${y1 + h * 0.4} ${x1 + w} ${y1 + h + Math.min(fall, 60)}H${x1 + Math.max(w - h, w * 0.35)}C${x1 + Math.max(w - h, w * 0.35)} ${y1 + h + 10} ${x1 + w * 0.3} ${y1 + h} ${x1} ${y1 + h}Z`}
                  fill={`url(#${fade}${i === worst ? "caution" : "flow"})`}
                />
              );
            })}
            {labels.map((l, i) => (
              <g key={l}>
                <rect
                  x={x(i)}
                  y={TOP}
                  width={NODE}
                  height={Math.max(2, j.reached[i]! * k)}
                  rx={2}
                  className={cn("fill-flow transition-opacity duration-200", lit && "opacity-20")}
                />
                {lit && (
                  <rect
                    x={x(i)}
                    y={offsets[i]![at]}
                    width={NODE}
                    height={Math.max(1, shown[i]! * k)}
                    rx={2}
                    className="fill-flow"
                  />
                )}
              </g>
            ))}
          </g>
        </svg>
        <ul aria-label="Channels" className="contents">
          {j.channels.map((c, i) => (
            <li key={c.channel} className="contents">
              <button
                type="button"
                aria-pressed={channel === c.channel}
                onClick={() => onChannel(channel === c.channel ? undefined : c.channel)}
                onPointerEnter={() => setHover(c.channel)}
                onPointerLeave={() => setHover(undefined)}
                onFocus={() => setHover(c.channel)}
                onBlur={() => setHover(undefined)}
                style={{ top: starts[i]!.y + starts[i]!.h / 2, width: LEFT - 10 }}
                className={cn(
                  "absolute left-0 flex -translate-y-1/2 items-baseline justify-end gap-2 rounded-md px-2 py-1 text-right text-sm outline-none transition-opacity duration-200 focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  lit && lit !== c.channel && "opacity-45",
                )}
              >
                <span className={cn("truncate font-medium", channel === c.channel && "underline underline-offset-4")}>
                  {c.channel}
                </span>
                <span className="text-muted-foreground tabular-nums">{count(c.reached[0]!)}</span>
              </button>
            </li>
          ))}
        </ul>
        {labels.map((l, i) => (
          <div key={l} className="absolute w-32 -translate-x-1/2 text-center" style={{ left: x(i) + NODE / 2, top: 0 }}>
            <span className="block text-xl leading-tight font-semibold">{count(shown[i]!)}</span>
            <span className="block truncate text-xs text-muted-foreground">{l}</span>
          </div>
        ))}
        {j.steps.map((s, i) => {
          const left = shown[i]! - shown[i + 1]!;
          return left > 0 ? (
            <span
              key={s}
              className={cn(
                "absolute -translate-x-1/2 text-xs whitespace-nowrap",
                i === worst ? "font-semibold" : "text-muted-foreground",
              )}
              style={{ left: x(i) + NODE + Math.min(90, (x(i + 1) - x(i)) * 0.55) * 0.75, top: height - 20 }}
            >
              {count(left)} {j.kind === "leads" && i > 0 ? "not yet" : "left"}
            </span>
          ) : null;
        })}
      </div>
    );
  }

  // On a phone, one step under the other.
  function down() {
    return (
      <>
        <div className="-mx-1 mb-5 flex flex-wrap gap-1" role="group" aria-label="Channels">
          {[undefined, ...j.channels.map((c) => c.channel)].map((c) => (
            <Button
              key={c ?? "all"}
              size="sm"
              variant={channel === c ? "secondary" : "ghost"}
              aria-pressed={channel === c}
              onClick={() => onChannel(c)}
            >
              {c ?? "All"}
            </Button>
          ))}
        </div>
        <ol className="grid gap-1">
          {labels.map((l, i) => (
            <li key={l}>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="font-medium">{l}</span>
                <span className="font-semibold tabular-nums">{count(shown[i]!)}</span>
              </div>
              <div className="h-7 overflow-hidden rounded-r-md bg-secondary">
                <div
                  className="h-full rounded-r-md bg-flow transition-[width] duration-500 ease-out"
                  style={{ width: `${share(shown[i]!, shown[0]!) * 100}%` }}
                />
              </div>
              <p className={cn("py-1.5 pl-1 text-xs", i === worst ? "font-semibold" : "text-muted-foreground")}>
                {i < labels.length - 1
                  ? shown[i]! > shown[i + 1]!
                    ? `${count(shown[i]! - shown[i + 1]!)} ${j.kind === "leads" && i > 0 ? "not yet" : "left"}`
                    : "No one left"
                  : ""}
              </p>
            </li>
          ))}
        </ol>
      </>
    );
  }
}

// B251: the wait between stages, each as long as it takes.
function Pace({ j }: { j: Journeys }) {
  const legs = j.pace
    .map((d, i) => ({ d, from: j.steps[i]!, to: j.steps[i + 1]! }))
    .filter((l): l is { d: number; from: string; to: string } => l.d !== null);
  // Added up as shown, so the parts make the whole.
  const all = legs.reduce((n, l) => n + Math.max(1, Math.round(l.d)), 0);
  const span = (d: number) => (d < 1 ? "Within a day" : plural(Math.round(d), "day"));
  return (
    <div>
      <p className="mb-5 font-display text-3xl font-semibold tracking-[-0.02em]">
        {span(all)}{" "}
        <span className="text-base font-normal tracking-normal text-muted-foreground">
          from {didInline(legs[0]!.from).replace("became a ", "")} to{" "}
          {didInline(legs.at(-1)!.to).replace("signed a ", "")}
        </span>
      </p>
      <ol className="flex flex-col gap-4 sm:flex-row sm:gap-0.5">
        {legs.map((l, i) => (
          <li
            key={l.to}
            style={{ flexGrow: Math.max(l.d, all * 0.18, 0.1) }}
            className="min-w-0 basis-0 max-sm:basis-auto"
          >
            <span
              aria-hidden
              className={cn("mb-2 block h-3 rounded-xs", i === 0 ? "bg-flow/45" : i === 1 ? "bg-flow/75" : "bg-flow")}
            />
            <span className="block font-semibold">{span(l.d)}</span>
            <span className="block text-sm text-muted-foreground">until they {didInline(l.to)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// Which visit people bought on.
function Visits({ took, total }: { took: Journeys["took"]; total: number }) {
  const top = Math.max(...took.map((t) => t.people));
  const NTH = ["First", "Second", "Third", "Fourth", "Later"];
  return (
    <ol className="grid grid-cols-5 items-start gap-3 sm:gap-6" aria-label="Visits before buying">
      {took.map((t, i) => (
        <li key={t.visit} className="grid justify-items-center gap-2 text-center">
          <span className="text-lg font-semibold">{percent(share(t.people, total))}</span>
          <span aria-hidden className="flex h-28 w-full items-end justify-center">
            <span
              className="w-6 rounded-t-sm bg-flow transition-[height] duration-500 ease-out"
              style={{ height: `${t.people ? Math.max(3, (t.people / top) * 100) : 0}%` }}
            />
          </span>
          <span className="w-full border-t pt-2 text-xs text-muted-foreground">
            {NTH[i]}
            <span className="block">{count(t.people)}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
