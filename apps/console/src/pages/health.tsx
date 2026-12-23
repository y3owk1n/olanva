import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link } from "react-router";
import { Bell, BellRing, HeartPulse, ShieldAlert, TriangleAlert } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { TextField } from "@/components/text-field";
import { EventPicker, useEventNames } from "@/components/event-picker";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/app/shell";
import {
  call,
  get,
  type Alert as AlertRow,
  type AlertRule,
  type Health,
  type MatchShares,
  type PathCounts,
  type Source,
  type Traffic,
  type Workspace,
} from "@/lib/api";
import { money, useGoals } from "@/lib/insights";
import { DayCounts } from "@/lib/day-counts";
import { tone, Week } from "@/components/week";
import { ago, count, deliveries, heldBecause, plural, sentence, sourceName, statusWord } from "@/lib/format";
import { ruleName } from "@/lib/tracking";
import { useAsked } from "@/lib/asked";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

// How it went, in a sentence. What a visitor's consent held back is not a failure.
function verdict(h: Health, win: "24h" | "7d"): string | undefined {
  const rows = Object.values(h.windows[win]).map((d) => ({ title: d.title, ...deliveries(d.paths) }));
  const sent = rows.reduce((n, r) => n + r.sent, 0);
  const bad = rows.filter((r) => r.failed).sort((a, b) => b.failed - a.failed);
  const when = win === "24h" ? "in the last 24 hours" : "in the last 7 days";
  if (bad.length)
    return `${plural(bad[0]!.failed, "event")} didn't reach ${bad[0]!.title} ${when}${bad.length > 1 ? `, and ${plural(bad.length - 1, "other tool")} had trouble too` : ""}.`;
  if (sent) return `All good. ${plural(sent, "event")} reached your tools ${when}, and none failed.`;
  return undefined;
}

export function HealthPage() {
  const { path } = useWorkspace();
  const [win, setWin] = useState<"24h" | "7d">("24h");
  const h = useQuery({
    queryKey: ["health", path],
    queryFn: () =>
      get<Health>(`${path}/health?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`),
    refetchInterval: 30_000,
  });
  const rows = Object.entries(h.data?.windows[win] ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return (
    <>
      <PageHeader
        title="Health"
        lede={(h.data && verdict(h.data, win)) ?? "Whether what happened on your site got to your tools."}
      >
        <Tabs value={win} onValueChange={(v) => setWin(v as typeof win)}>
          <TabsList>
            <TabsTrigger value="24h">24 hours</TabsTrigger>
            <TabsTrigger value="7d">7 days</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      {h.error && <Failed error={h.error} retry={() => h.refetch()} />}
      {h.data && <TrafficLine t={h.data.traffic[win]} />}
      {h.data && rows.length === 0 && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HeartPulse />
            </EmptyMedia>
            <EmptyTitle>Nothing was sent {win === "24h" ? "in the last 24 hours" : "in the last 7 days"}</EmptyTitle>
            <EmptyDescription>Your tools show here once events go to them.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <div className="grid gap-4">
        {rows.map(([name, d]) => (
          <section
            key={name}
            id={name}
            aria-labelledby={`h-${name}`}
            className="scroll-mt-8 rounded-xl border bg-card p-5"
          >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 id={`h-${name}`} className="flex items-baseline gap-2 text-lg font-semibold">
                <Link to={`../destinations/${name}`} relative="path" className="underline-offset-4 hover:underline">
                  {d.title}
                </Link>
                {rows.filter(([, x]) => x.title === d.title).length > 1 && (
                  <span className="text-sm font-normal text-muted-foreground">{name}</span>
                )}
              </h2>
              {h.data?.days[name] && <Week days={h.data.days[name]} />}
              <ReplayDead
                destination={name}
                dead={Object.values(d.paths).reduce((n, p) => n + (p.statuses["dead"] ?? 0), 0)}
              />
            </div>
            <div className="grid gap-5">
              {h.data?.csp
                .filter((r) => r.destination === name)
                .map((r) => (
                  <Alert key={`${r.host} ${r.directive}`} variant="destructive">
                    <ShieldAlert />
                    <AlertTitle>Your site blocks {r.host}</AlertTitle>
                    <AlertDescription>
                      Add it to {r.directive} in your site&apos;s Content Security Policy, or {d.title} cannot run on
                      the page. Last seen {ago(r.lastSeenAt)}.
                    </AlertDescription>
                  </Alert>
                ))}
              {Object.entries(d.paths).map(([p, counts]) => (
                <PathBar key={p} path={p} counts={counts} />
              ))}
              {h.data?.match[name] && <Match name={name} m={h.data.match[name]} />}
            </div>
          </section>
        ))}
      </div>
      {h.data && h.data.rules.length > 0 && <RuleFires rules={h.data.rules} />}
      {/* After the counts load, so nothing shifts it while someone reaches for it. */}
      {(h.data || h.error) && <Alerts />}
    </>
  );
}

// B164: each published codeless rule's fires per day, and a warning when a steady rule went quiet.
function RuleFires({ rules }: { rules: Health["rules"] }) {
  return (
    <section aria-labelledby="h-rules" className="mt-12">
      <h2 id="h-rules" className="text-lg font-semibold">
        Caught on your pages
      </h2>
      <p className="mt-0.5 text-sm text-muted-foreground">
        How often each was caught, day by day. One stops when the page it watches changes.
      </p>
      <ul className="mt-4 grid divide-y rounded-xl border bg-card" aria-label="Caught on your pages">
        {rules.map((r) => (
          <li key={r.id} className="grid gap-3 p-4">
            <p className="font-medium">
              {r.event} <span className="text-sm font-normal text-muted-foreground">{ruleName(r.id)}</span>
              {!r.enabled && (
                <Badge variant="secondary" className="ml-2">
                  Off
                </Badge>
              )}
            </p>
            {r.silent && (
              <Alert variant="destructive">
                <TriangleAlert />
                <AlertTitle>{ruleName(r.id)} stopped</AlertTitle>
                <AlertDescription>
                  It was caught every day for a week and not once yesterday. The page may have changed. Try it on your
                  site from Tracking.
                </AlertDescription>
              </Alert>
            )}
            <DayCounts days={r.days} label={`${r.id} per day`} />
          </li>
        ))}
      </ul>
    </section>
  );
}

// B134: events from before consent carry the page's own id, so they are not visitors.
function TrafficLine({ t }: { t: Traffic }) {
  if (t.events === 0) return null;
  return (
    <p className="mb-6 text-sm text-muted-foreground">
      <span className="font-medium text-foreground">{plural(t.events, "event", "events")}</span> came in
      {t.beforeConsent > 0 &&
        `, ${count(t.beforeConsent)} of them before the visitor answered your consent banner`}.{" "}
      <span className="font-medium text-foreground">{plural(t.visitors, "visitor", "visitors")}</span> said yes to being
      counted.
    </p>
  );
}

function PathBar({ path, counts }: { path: string; counts: PathCounts }) {
  const parts = Object.entries(counts.statuses).sort(([, a], [, b]) => b - a);
  return (
    <div>
      <p className="mb-1.5 text-sm">
        <span className="font-medium">{path === "browser" ? "From your pages" : "From our server"}</span>{" "}
        <span className="text-muted-foreground">{count(counts.total)} events</span>
      </p>
      <div
        className="flex h-3 overflow-hidden rounded-sm bg-secondary"
        role="img"
        aria-label={parts.map(([s, n]) => `${statusWord(s)} ${n}`).join(", ")}
      >
        {parts.map(([s, n]) => (
          <span key={s} className={tone(s)} style={{ width: `${(n / counts.total) * 100}%` }} />
        ))}
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {parts.map(([s, n]) => (
          <div key={s} className="flex items-center gap-1.5">
            <span aria-hidden className={`size-2.5 rounded-[2px] ${tone(s)}`} />
            <dt>{sentence(statusWord(s))}</dt>
            <dd className="font-medium tabular-nums">{count(n)}</dd>
          </div>
        ))}
      </dl>
      {Object.keys(counts.skipped).length > 0 && (
        <ul className="mt-2 text-sm text-muted-foreground">
          {Object.entries(counts.skipped).map(([why, n]) => (
            <li key={why}>
              {count(n)} held back because {heldBecause(why)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// B36: dead deliveries go again, through the worker.
function ReplayDead({ destination, dead }: { destination: string; dead: number }) {
  const { ws, path } = useWorkspace();
  const replay = useMutation({
    mutationFn: () => call("POST", `${path}/replays`, { destinations: [destination], mode: "dead" }),
    onSuccess: () => toast.success(`Sending ${count(dead)} again. How it went shows under History`),
    onError: showError,
  });
  if (dead === 0 || !can(ws, "edit")) return null;
  return (
    <Button variant="outline" size="sm" disabled={replay.isPending} onClick={() => replay.mutate()}>
      Send {dead === 1 ? "the one that failed" : `the ${count(dead)} that failed`} again
    </Button>
  );
}

// currency is what the workspace reports in, for an amount.
function useAlerts() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["alerts", path],
    queryFn: () => get<{ rules: AlertRule[]; alerts: AlertRow[]; currency: string | null }>(`${path}/alerts`),
  });
}

function Alerts() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useAlerts();
  const remove = useMutation({
    mutationFn: (id: string) => call("DELETE", `${path}/alert-rules/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["alerts", path] }),
    onError: showError,
  });
  // Sent here by a link to #alerts, which is only on the page once loaded.
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = !!q.data;
  useEffect(() => {
    if (loaded && window.location.hash === "#alerts") heading.current?.scrollIntoView({ block: "start" });
  }, [loaded]);
  const rules = q.data?.rules ?? [];
  const open = (q.data?.alerts ?? []).filter((a) => !a.closedAt);

  return (
    <section aria-labelledby="alerts" className="mt-12">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 ref={heading} id="alerts" className="text-lg font-semibold">
            Alerts
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Get an email, or a Slack or Discord message, when something needs a look.
          </p>
        </div>
        {can(ws, "edit") && <AlertForm />}
      </div>
      {open.length > 0 && (
        <div className="mb-4 grid gap-2">
          {open.map((a) => (
            <Alert key={a.id} variant="destructive">
              <BellRing />
              <AlertTitle>{a.message}</AlertTitle>
              <AlertDescription>Since {ago(a.openedAt)}</AlertDescription>
            </Alert>
          ))}
        </div>
      )}
      {q.error ? (
        <Failed error={q.error} retry={() => q.refetch()} />
      ) : !q.data ? null : rules.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Bell />
            </EmptyMedia>
            <EmptyTitle>Nobody hears when something breaks</EmptyTitle>
            <EmptyDescription>
              Be told when sales fall, when an ad spends and brings nothing, or when a tool stops taking your events.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup aria-label="Alerts" className="rounded-xl border bg-card">
          {rules.map((r, i) => (
            <div role="listitem" key={r.id}>
              {i > 0 && <ItemSeparator />}
              <Item className="rounded-none">
                <ItemMedia variant="icon" className="size-9 rounded-lg text-muted-foreground">
                  <Bell />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{watches(r, ws.kind)}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    Tells{" "}
                    {[
                      ...r.emails,
                      ...(r.slackHint ? [`${r.chat === "discord" ? "Discord" : "Slack"} (…${r.slackHint})`] : []),
                    ].join(", ") || "no one, it only shows here"}
                  </ItemDescription>
                </ItemContent>
                {can(ws, "edit") && (
                  <ItemActions>
                    <Confirm
                      title="Remove this alert?"
                      description={watches(r, ws.kind)}
                      action="Remove"
                      onConfirm={() => remove.mutate(r.id)}
                    >
                      <Button variant="ghost" size="sm" aria-label={`Remove ${watches(r, ws.kind)}`}>
                        Remove
                      </Button>
                    </Confirm>
                  </ItemActions>
                )}
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
    </section>
  );
}

const SPANS: [window: string, words: string][] = [
  ["1h", "an hour"],
  ["6h", "6 hours"],
  ["1d", "a day"],
  ["7d", "a week"],
];
// 24h and 1d are one span, and one set over the API can be any.
const spanWords = (w: string) => SPANS.find(([k]) => k === (w === "24h" ? "1d" : w))?.[1] ?? w;
function watches(
  r: Pick<AlertRule, "kind" | "destination" | "source" | "event" | "direction" | "threshold" | "window" | "currency">,
  kind: Workspace["kind"],
): string {
  if (r.kind === "drop")
    return `Orders, leads or visitors fall ${r.threshold}% or more below usual`.replace(
      /^Orders, leads/,
      kind === "both" ? "Orders, leads" : kind === "leads" ? "Leads" : "Orders",
    );
  if (r.kind === "waste") return `An ad costs ${money(r.threshold, r.currency)} in a week and brings nothing`;
  if (r.kind === "goal") return "A goal won't be reached this month";
  if (r.kind === "silence") return `Nothing comes from ${sourceName(r.source ?? "")} for ${spanWords(r.window)}`;
  const tool = r.destination === "*" ? "any tool" : r.destination;
  if (r.kind === "dead")
    return r.threshold
      ? `More than ${count(r.threshold)} events don't reach ${tool} in ${spanWords(r.window)}`
      : `An event doesn't reach ${tool}`;
  if (r.direction === "below" && r.threshold === 1) return `${r.event} doesn't happen for ${spanWords(r.window)}`;
  return `${r.event} happens ${r.direction === "below" ? "fewer" : "more"} than ${r.threshold === 1 ? "once" : `${count(r.threshold)} times`} in ${spanWords(r.window)}`;
}

function Span({ value, onChange }: { value: string; onChange: (w: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label="How long" className="w-28 bg-card">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {SPANS.map(([k, words]) => (
          <SelectItem key={k} value={k}>
            {words}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// An alert as a sentence with its blanks filled in, so what it says is what it does.
function AlertForm() {
  const { path, me, ws } = useWorkspace();
  const qc = useQueryClient();
  const draft = useDraft();
  const [open, setOpen] = useAsked("alert");
  const [kind, setKind] = useState<AlertRule["kind"]>("drop");
  const [fall, setFall] = useState("30");
  const [cost, setCost] = useState("");
  const goals = useGoals().data;
  const currency = useAlerts().data?.currency ?? null;
  const all = useQuery({
    queryKey: ["sources", path],
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
  });
  const known = useEventNames();
  const [destination, setDestination] = useState("*");
  const [picked, setSource] = useState<string>();
  const [event, setEvent] = useState(ws.kind === "leads" ? "Lead Created" : "Order Completed");
  const [direction, setDirection] = useState<"above" | "below">("below");
  const [times, setTimes] = useState("1");
  const [span, setSpan] = useState("1d");
  const [busy, setBusy] = useState(false);
  const sources = (all.data ?? []).filter((s) => s.module !== "csv");
  const source = picked ?? sources.find((s) => s.type === "browser")?.name ?? sources[0]?.name;
  const month = known.data?.find((e) => e.name === event)?.count ?? 0;
  const destinations = Object.keys(draft.data?.config.destinations ?? {});

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    const threshold =
      kind === "volume"
        ? Math.max(0, Math.round(Number(times)))
        : kind === "drop"
          ? Number(fall)
          : kind === "waste"
            ? Math.max(1, Math.round(Number(cost)))
            : 0;
    const rule = {
      kind,
      destination: kind === "dead" ? destination : null,
      source: kind === "silence" ? (source ?? null) : null,
      event: kind === "volume" ? event : null,
      window: kind === "dead" ? "1h" : span,
      threshold,
      direction: kind === "volume" ? direction : ("above" as const),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    setBusy(true);
    try {
      await call("POST", `${path}/alert-rules`, {
        name: watches({ ...rule, currency }, ws.kind).slice(0, 100),
        ...Object.fromEntries(Object.entries(rule).filter(([, v]) => v !== null)),
        emails: text("emails")
          .split(/[\s,]+/)
          .filter(Boolean),
        ...(text("slack") ? { slackWebhook: text("slack") } : {}),
      });
      await qc.invalidateQueries({ queryKey: ["alerts", path] });
      setOpen(false);
      toast.success("You'll hear about it");
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  const row =
    "flex cursor-pointer items-start gap-3 rounded-lg border px-4 py-3.5 transition-colors duration-150 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-card";
  const blanks = "mt-3 flex animate-in flex-wrap items-center gap-2 duration-150 fade-in";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Bell /> Add an alert
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-xl" id="tell-me">
            Tell me when
          </DialogTitle>
          <DialogDescription className="sr-only">Choose what to be told about, and where.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="grid gap-6">
          <RadioGroup
            value={kind}
            onValueChange={(v) => setKind(v as typeof kind)}
            aria-labelledby="tell-me"
            className="gap-2.5"
          >
            <div className={row}>
              <RadioGroupItem value="drop" id="when-drop" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-drop" className="cursor-pointer text-base">
                  My numbers fall
                </Label>
                {kind === "drop" && (
                  <>
                    <div className={blanks}>
                      {{ shop: "Orders", leads: "Leads", both: "Orders, leads" }[ws.kind]} or visitors fall
                      <Select value={fall} onValueChange={setFall}>
                        <SelectTrigger aria-label="How far" className="bg-card">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {["20", "30", "50"].map((p) => (
                            <SelectItem key={p} value={p}>
                              {p}%
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      or more below usual
                    </div>
                    <p className="mt-2.5 text-sm text-muted-foreground">
                      Compares the last 3 days with the same days of the 4 weeks before. A fall that happens by chance
                      is left out.
                    </p>
                  </>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="waste" id="when-waste" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-waste" className="cursor-pointer text-base">
                  An ad costs money and brings nothing
                </Label>
                {kind === "waste" && (
                  <div className={blanks}>
                    A campaign costs {currency ?? ""}
                    <Input
                      aria-label="How much"
                      type="number"
                      min={1}
                      step={1}
                      required
                      value={cost}
                      onChange={(e) => setCost(e.target.value)}
                      placeholder="200"
                      className="w-28 bg-card"
                    />
                    or more in a week, with no {{ shop: "orders", leads: "leads", both: "orders or leads" }[ws.kind]}
                  </div>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="goal" id="when-goal" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-goal" className="cursor-pointer text-base">
                  A goal won&apos;t be reached
                </Label>
                {kind === "goal" && (
                  <p className="mt-2.5 text-sm text-muted-foreground">
                    {goals?.length === 0 ? (
                      <>
                        You have none yet.{" "}
                        <Link to="../performance?do=goals" relative="path" className="underline underline-offset-4">
                          Set a goal
                        </Link>{" "}
                        first.
                      </>
                    ) : (
                      "When this month is heading more than 10% short of one, or ads cost more than you wanted to pay."
                    )}
                  </p>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="dead" id="when-dead" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-dead" className="cursor-pointer text-base">
                  An event doesn&apos;t reach a tool
                </Label>
                {kind === "dead" && (
                  <div className={blanks}>
                    An event doesn&apos;t reach
                    <Select value={destination} onValueChange={setDestination}>
                      <SelectTrigger aria-label="Which tool" className="bg-card">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="*">any tool</SelectItem>
                        {destinations.map((d) => (
                          <SelectItem key={d} value={d}>
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="volume" id="when-volume" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-volume" className="cursor-pointer text-base">
                  {ws.kind === "leads" ? "Leads" : "Orders"}, or anything else, slow down or jump
                </Label>
                {kind === "volume" && (
                  <>
                    <div className={blanks}>
                      <EventPicker label="Event" value={event} onChange={setEvent} />
                      happens
                      <Select value={direction} onValueChange={(v) => setDirection(v as typeof direction)}>
                        <SelectTrigger aria-label="Fewer or more" className="bg-card">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="below">fewer than</SelectItem>
                          <SelectItem value="above">more than</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        aria-label="How many times"
                        type="number"
                        min={direction === "below" ? 1 : 0}
                        required
                        value={times}
                        onChange={(e) => setTimes(e.target.value)}
                        className="w-20 bg-card"
                      />
                      times in <Span value={span} onChange={setSpan} />
                    </div>
                    {month > 0 && (
                      <p className="mt-2.5 text-sm text-muted-foreground">
                        {month >= 30
                          ? `It happens about ${count(Math.round(month / 30))} times a day now.`
                          : `It happened ${plural(month, "time")} in the last 30 days.`}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
            <div className={row}>
              <RadioGroupItem value="silence" id="when-silence" className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <Label htmlFor="when-silence" className="cursor-pointer text-base">
                  My site or an app goes quiet
                </Label>
                {kind === "silence" && (
                  <div className={blanks}>
                    Nothing comes from
                    <Select value={source ?? ""} onValueChange={setSource}>
                      <SelectTrigger aria-label="Source" className="bg-card">
                        <SelectValue placeholder="Choose a source" />
                      </SelectTrigger>
                      <SelectContent>
                        {sources.map((s) => (
                          <SelectItem key={s.id} value={s.name}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    for <Span value={span} onChange={setSpan} />
                  </div>
                )}
              </div>
            </div>
          </RadioGroup>
          {me.mail ? (
            <TextField
              label="Email"
              name="emails"
              defaultValue={me.email}
              placeholder="you@shop.example, team@shop.example"
            />
          ) : (
            <TextField
              label="Email"
              name="emails"
              disabled
              hint="Email is off on this server. An admin turns it on. Slack and Discord still work."
            />
          )}
          <TextField
            label="Slack or Discord"
            name="slack"
            type="url"
            placeholder="Paste a channel's webhook link"
            hint="Kept secret. Only its last four characters are shown again."
          />
          <DialogFooter>
            <Button type="submit" disabled={busy || (kind === "silence" && !source) || (kind === "waste" && !currency)}>
              Add the alert
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

// B130: how well an ad destination's conversions can be matched to the ad click.
function Match({ name, m }: { name: string; m: { week: MatchShares; before: MatchShares; warnings: string[] } }) {
  if (m.week.conversions === 0)
    return (
      <p className="text-sm text-muted-foreground">
        No sale or lead went to it in the last 7 days, so there is nothing to match yet.
      </p>
    );
  const rows: [string, keyof MatchShares][] = [
    ["Came with the ad click", "clickId"],
    ["Came with an email", "email"],
    ["Came with the tool's own cookie", "cookie"],
  ];
  return (
    <div aria-label={`How ${name} can tell who they were`}>
      <p className="mb-1 text-sm font-medium">
        How it can tell who the {plural(m.week.conversions, "sale or lead", "sales and leads")} of the last 7 days were
      </p>
      <dl className="flex flex-wrap gap-x-8 gap-y-1 text-sm">
        {rows.map(([label, k]) => (
          <div key={k} className="flex gap-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">
              {pct(m.week[k])}
              {m.before.conversions > 0 && <span className="text-muted-foreground"> (was {pct(m.before[k])})</span>}
            </dd>
          </div>
        ))}
      </dl>
      {m.warnings.map((w) => (
        <Alert key={w} variant="destructive" className="mt-3">
          <TriangleAlert />
          <AlertTitle>{w}</AlertTitle>
        </Alert>
      ))}
    </div>
  );
}
