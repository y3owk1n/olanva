import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link } from "react-router";
import { Bell, BellRing, HeartPulse, ShieldAlert, TriangleAlert } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { TextField } from "@/components/text-field";
import { EventPicker } from "@/components/event-picker";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/app/shell";
import { call, get, type Alert as AlertRow, type AlertRule, type Health, type HealthDay, type MatchShares, type PathCounts, type Source, type Traffic } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago, count, deliveries, plural, sentence, statusWord } from "@/lib/format";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

// Labels come from the API as they are (B129). Only their colour is decided here.
function tone(status: string): string {
  if (status === "dead" || status === "failed") return "bg-fault";
  if (status === "pending" || status === "retrying") return "bg-caution";
  if (status === "unconfirmed") return "bg-caution/50";
  if (status === "skipped") return "bg-[repeating-linear-gradient(135deg,var(--input)_0_3px,transparent_3px_6px)]";
  return "bg-flow";
}

// How it went, in a sentence. What a visitor's consent held back is not a failure.
function verdict(h: Health, win: "24h" | "7d"): string | undefined {
  const rows = Object.values(h.windows[win]).map((d) => ({ title: d.title, ...deliveries(d.paths) }));
  const sent = rows.reduce((n, r) => n + r.sent, 0);
  const bad = rows.filter((r) => r.failed).sort((a, b) => b.failed - a.failed);
  const when = win === "24h" ? "in the last 24 hours" : "in the last 7 days";
  if (bad.length) return `${plural(bad[0]!.failed, "event")} didn't reach ${bad[0]!.title} ${when}${bad.length > 1 ? `, and ${plural(bad.length - 1, "other tool")} had trouble too` : ""}.`;
  if (sent) return `All good. ${plural(sent, "event")} reached your tools ${when}, and none failed.`;
  return undefined;
}

// A tool's week: what got there, what failed, and what was held back, a column a day.
function Week({ days }: { days: HealthDay[] }) {
  const top = Math.max(1, ...days.map((d) => d.sent + d.failed + d.skipped + d.waiting));
  const name = (d: string) => new Intl.DateTimeFormat("en", { weekday: "short" }).format(new Date(`${d}T12:00:00`));
  const part = (n: number, tone: string) => (n ? <span className={`block w-full ${tone}`} style={{ height: `${(n / top) * 100}%`, minHeight: 2 }} /> : null);
  return (
    <ol aria-label="The last 7 days" className="ml-auto flex items-end gap-1.5">
      {days.map((d) => {
        const says = [d.sent && `${count(d.sent)} sent`, d.failed && `${count(d.failed)} failed`, d.skipped && `${count(d.skipped)} skipped`, d.waiting && `${count(d.waiting)} waiting`].filter(Boolean).join(", ") || "nothing";
        return (
          <li key={d.day} className="grid w-7 justify-items-center gap-1" title={`${name(d.day)}: ${says}`}>
            <span className="flex h-9 w-3.5 flex-col justify-end gap-px overflow-hidden rounded-t-xs">
              {d.sent + d.failed + d.skipped + d.waiting === 0 && <span className="block h-px w-full bg-border" />}
              {part(d.skipped, tone("skipped"))}
              {part(d.waiting, "bg-caution")}
              {part(d.failed, "bg-fault")}
              {part(d.sent, "bg-flow")}
            </span>
            <span className="text-[11px] leading-none text-muted-foreground" aria-hidden>
              {name(d.day).slice(0, 2)}
            </span>
            <span className="sr-only">
              {name(d.day)}, {says}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function HealthPage() {
  const { path } = useWorkspace();
  const [win, setWin] = useState<"24h" | "7d">("24h");
  const h = useQuery({ queryKey: ["health", path], queryFn: () => get<Health>(`${path}/health?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`), refetchInterval: 30_000 });
  const rows = Object.entries(h.data?.windows[win] ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return (
    <>
      <PageHeader title="Health" lede={(h.data && verdict(h.data, win)) ?? "What happened to every event sent to each destination."}>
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
            <EmptyTitle>Nothing sent in this window</EmptyTitle>
            <EmptyDescription>Destinations show here once events reach them.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <div className="grid gap-4">
        {rows.map(([name, d]) => (
          <section key={name} id={name} aria-labelledby={`h-${name}`} className="scroll-mt-8 rounded-xl border bg-card p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 id={`h-${name}`} className="flex items-baseline gap-2 text-lg font-semibold">
                <Link to={`../destinations/${name}`} relative="path" className="underline-offset-4 hover:underline">
                  {d.title}
                </Link>
                {name !== d.title.toLowerCase() && <span className="text-sm font-normal text-muted-foreground">{name}</span>}
              </h2>
              {h.data?.days[name] && <Week days={h.data.days[name]} />}
              <ReplayDead destination={name} dead={Object.values(d.paths).reduce((n, p) => n + (p.statuses["dead"] ?? 0), 0)} />
            </div>
            <div className="grid gap-5">
              {h.data?.csp
                .filter((r) => r.destination === name)
                .map((r) => (
                  <Alert key={`${r.host} ${r.directive}`} variant="destructive">
                    <ShieldAlert />
                    <AlertTitle>Your site blocks {r.host}</AlertTitle>
                    <AlertDescription>
                      Add it to {r.directive} in your site&apos;s Content Security Policy, or {d.title} cannot run on the page. Last seen {ago(r.lastSeenAt)}.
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
        Codeless events
      </h2>
      <p className="mt-0.5 text-sm text-muted-foreground">Fires per day. A rule stops firing when the page it reads changes.</p>
      <ul className="mt-4 grid divide-y rounded-xl border bg-card" aria-label="Codeless rules">
        {rules.map((r) => (
          <li key={r.id} className="grid gap-3 p-4">
            <p className="font-medium">
              {r.event} <span className="text-sm font-normal text-muted-foreground">{r.id}</span>
              {!r.enabled && (
                <Badge variant="secondary" className="ml-2">
                  Off
                </Badge>
              )}
            </p>
            {r.silent && (
              <Alert variant="destructive">
                <TriangleAlert />
                <AlertTitle>{r.id} stopped firing</AlertTitle>
                <AlertDescription>It fired every day for a week and not once yesterday. The page may have changed. Test it on the live site from Codeless events.</AlertDescription>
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
      <span className="font-medium text-foreground">{plural(t.events, "event", "events")}</span> collected, {count(t.beforeConsent)} before consent.{" "}
      <span className="font-medium text-foreground">{plural(t.visitors, "visitor", "visitors")}</span>, counted once they consent.
    </p>
  );
}

function PathBar({ path, counts }: { path: string; counts: PathCounts }) {
  const parts = Object.entries(counts.statuses).sort(([, a], [, b]) => b - a);
  return (
    <div>
      <p className="mb-1.5 text-sm">
        <span className="font-medium">{path === "browser" ? "From the page" : "From the server"}</span> <span className="text-muted-foreground">{count(counts.total)} events</span>
      </p>
      <div className="flex h-3 overflow-hidden rounded-sm bg-secondary" role="img" aria-label={parts.map(([s, n]) => `${statusWord(s)} ${n}`).join(", ")}>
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
              {count(n)} skipped because {why}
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
    onSuccess: () => toast.success(`Replay queued for ${plural(dead, "failed delivery", "failed deliveries")}. The report is under History`),
    onError: showError,
  });
  if (dead === 0 || !can(ws, "edit")) return null;
  return (
    <Button variant="outline" size="sm" disabled={replay.isPending} onClick={() => replay.mutate()}>
      Replay {plural(dead, "failed delivery", "failed deliveries")}
    </Button>
  );
}

function Alerts() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["alerts", path], queryFn: () => get<{ rules: AlertRule[]; alerts: AlertRow[] }>(`${path}/alerts`) });
  const remove = useMutation({
    mutationFn: (id: string) => call("DELETE", `${path}/alert-rules/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["alerts", path] }),
    onError: showError,
  });
  const rules = q.data?.rules ?? [];
  const byId = new Map(rules.map((r) => [r.id, r]));
  const open = (q.data?.alerts ?? []).filter((a) => !a.closedAt);

  return (
    <section aria-labelledby="alerts" className="mt-12">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="alerts" className="text-lg font-semibold">
            Alerts
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Get an email, or a Slack or Discord message, when something needs a look.</p>
        </div>
        {can(ws, "edit") && <AlertForm />}
      </div>
      {open.length > 0 && (
        <div className="mb-4 grid gap-2">
          {open.map((a) => (
            <Alert key={a.id} variant="destructive">
              <BellRing />
              <AlertTitle>{a.message}</AlertTitle>
              <AlertDescription>
                {byId.get(a.ruleId)?.name}. Raised {ago(a.openedAt)}
              </AlertDescription>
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
            <EmptyTitle>No alert rules</EmptyTitle>
            <EmptyDescription>Hear about failed deliveries, a drop in an event, or a source going quiet.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ItemGroup aria-label="Alert rules" className="rounded-xl border bg-card">
          {rules.map((r, i) => (
            <div role="listitem" key={r.id}>
              {i > 0 && <ItemSeparator />}
              <Item className="rounded-none">
                <ItemMedia variant="icon" className="size-9 rounded-lg text-muted-foreground">
                  <Bell />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{r.name}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {r.kind === "silence" ? `Nothing from ${r.source} in ${r.window}` : `${r.kind === "dead" ? `Failed deliveries to ${r.destination}` : `${r.event} events`} ${r.direction} ${count(r.threshold)} in ${r.window}`}. Tells {[...r.emails, ...(r.slackHint ? [`${r.chat === "discord" ? "Discord" : "Slack"} (…${r.slackHint})`] : [])].join(", ") || "no one yet"}
                  </ItemDescription>
                </ItemContent>
                {can(ws, "edit") && (
                  <ItemActions>
                    <Confirm title={`Remove ${r.name}?`} action="Remove" onConfirm={() => remove.mutate(r.id)}>
                      <Button variant="ghost" size="sm">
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

function AlertForm() {
  const { path, me } = useWorkspace();
  const qc = useQueryClient();
  const draft = useDraft();
  const [kind, setKind] = useState<"dead" | "volume" | "silence">("dead");
  const sources = useQuery({ queryKey: ["sources", path], queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources) });
  const [source, setSource] = useState<string>("");
  // A volume rule is usually about a drop.
  const [direction, setDirection] = useState<"above" | "below">("below");
  const [open, setOpen] = useState(false);
  const destinations = Object.keys(draft.data?.config.destinations ?? {});
  const [destination, setDestination] = useState<string>("");
  const [event, setEvent] = useState("");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    try {
      await call("POST", `${path}/alert-rules`, {
        name: text("name"),
        kind,
        ...(kind === "dead" ? { destination } : kind === "silence" ? { source } : { event }),
        window: text("window"),
        ...(kind !== "silence" && { threshold: Number(text("threshold")), direction: kind === "dead" ? "above" : direction }),
        emails: text("emails").split(/[\s,]+/).filter(Boolean),
        ...(text("slack") ? { slackWebhook: text("slack") } : {}),
      });
      await qc.invalidateQueries({ queryKey: ["alerts", path] });
      setOpen(false);
      toast.success("Alert rule added");
    } catch (err) {
      showError(err);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Add alert rule
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add alert rule</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-5">
          <TextField label="Name" name="name" required placeholder="Meta purchases failing" />
          <Field>
            <FieldLabel>Watch</FieldLabel>
            <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="dead">Failed deliveries to a destination</SelectItem>
                <SelectItem value="volume">How many times an event arrives</SelectItem>
                <SelectItem value="silence">A source going quiet</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {kind === "silence" ? (
            <Field>
              <FieldLabel>Source</FieldLabel>
              <Select value={source} onValueChange={setSource}>
                <SelectTrigger aria-label="Source">
                  <SelectValue placeholder="Choose a source" />
                </SelectTrigger>
                <SelectContent>
                  {(sources.data ?? []).map((s) => (
                    <SelectItem key={s.id} value={s.name}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : kind === "dead" ? (
            <Field>
              <FieldLabel>Destination</FieldLabel>
              <Select value={destination} onValueChange={setDestination}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a destination" />
                </SelectTrigger>
                <SelectContent>
                  {destinations.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : (
            <>
              <Field>
                <FieldLabel>Event</FieldLabel>
                <EventPicker label="Event" value={event} onChange={setEvent} className="w-full" />
              </Field>
              <Field>
                <FieldLabel>Alert when the count is</FieldLabel>
                <Select value={direction} onValueChange={(v) => setDirection(v as typeof direction)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="below">Below the threshold</SelectItem>
                    <SelectItem value="above">Above the threshold</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </>
          )}
          {kind === "silence" ? (
            <TextField label="Nothing arrives for" name="window" required defaultValue="24h" hint="Such as 6h or 2d" />
          ) : (
            <div className="grid grid-cols-2 gap-4">
              <TextField label="Threshold" name="threshold" type="number" min={0} required defaultValue="1" />
              <TextField label="Within" name="window" required defaultValue="1h" hint="Such as 15m, 1h or 1d" />
            </div>
          )}
          {me.mail ? (
            <TextField label="Email to" name="emails" placeholder="you@shop.example, team@shop.example" />
          ) : (
            <TextField label="Email to" name="emails" disabled hint="Email is off on this server. An admin turns it on. Slack and Discord still work." />
          )}
          <TextField label="Slack or Discord webhook" name="slack" type="url" placeholder="Paste a channel's webhook link" hint="Stored sealed. Only its last four characters are shown again." />
          <DialogFooter>
            <Button type="submit">Add alert rule</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

// B130: how well an ad destination's conversions can be matched to the ad click.
function Match({ name, m }: { name: string; m: { week: MatchShares; before: MatchShares; warnings: string[] } }) {
  if (m.week.conversions === 0) return <p className="text-sm text-muted-foreground">No conversions delivered in the last 7 days, so match signals have nothing to show.</p>;
  const rows: [string, keyof MatchShares][] = [
    ["Click id", "clickId"],
    ["Email", "email"],
    ["Vendor cookie", "cookie"],
  ];
  return (
    <div aria-label={`Match signals for ${name}`}>
      <p className="mb-1 text-sm font-medium">Match signals on {plural(m.week.conversions, "conversion", "conversions")} in the last 7 days</p>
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
