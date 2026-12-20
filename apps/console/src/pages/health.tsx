import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/app/shell";
import { call, get, type Alert, type AlertRule, type Health, type MatchShares, type PathCounts, type Source, type Traffic } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago, count, plural } from "@/lib/format";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

// Labels come from the API as they are (B129). Only their colour is decided here.
function tone(status: string): string {
  if (status === "dead" || status === "failed") return "bg-fault";
  if (status === "pending" || status === "retrying") return "bg-caution";
  if (status === "unconfirmed") return "bg-caution/50";
  if (status === "skipped") return "bg-[repeating-linear-gradient(135deg,var(--input)_0_3px,transparent_3px_6px)]";
  return "bg-flow";
}

export function HealthPage() {
  const { path } = useWorkspace();
  const [win, setWin] = useState<"24h" | "7d">("24h");
  const h = useQuery({ queryKey: ["health", path], queryFn: () => get<Health>(`${path}/health`), refetchInterval: 30_000 });
  const rows = Object.entries(h.data?.windows[win] ?? {}).sort(([a], [b]) => a.localeCompare(b));

  return (
    <>
      <PageHeader title="Health" lede="Every event routed to a destination, and what happened to it. The counts for each destination add up to what was routed.">
        <Tabs value={win} onValueChange={(v) => setWin(v as typeof win)}>
          <TabsList>
            <TabsTrigger value="24h">24 hours</TabsTrigger>
            <TabsTrigger value="7d">7 days</TabsTrigger>
          </TabsList>
        </Tabs>
      </PageHeader>
      {h.error && <Failed error={h.error} retry={() => h.refetch()} />}
      {h.data && <TrafficLine t={h.data.traffic[win]} />}
      {h.data && rows.length === 0 && <p className="text-muted-foreground">Nothing routed in this window yet. Destinations show here once events reach them.</p>}
      <div className="grid gap-10">
        {rows.map(([name, d]) => (
          <section key={name} id={name} aria-labelledby={`h-${name}`} className="scroll-mt-8">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
              <h2 id={`h-${name}`} className="text-xl font-semibold">
                {d.title} <span className="font-mono text-sm font-normal text-muted-foreground">{name}</span>
              </h2>
              <ReplayDead destination={name} dead={Object.values(d.paths).reduce((n, p) => n + (p.statuses["dead"] ?? 0), 0)} />
            </div>
            <div className="grid gap-5">
              {Object.entries(d.paths).map(([p, counts]) => (
                <PathBar key={p} path={p} counts={counts} />
              ))}
              {h.data?.match[name] && <Match name={name} m={h.data.match[name]} />}
              {h.data?.csp
                .filter((r) => r.destination === name)
                .map((r) => (
                  <p key={`${r.host} ${r.directive}`} role="alert" className="text-sm font-medium text-destructive">
                    Your site&apos;s Content Security Policy blocks {r.host}. Add it to {r.directive} on your site, or {d.title} cannot run on the page. Last seen {ago(r.lastSeenAt)}.
                  </p>
                ))}
            </div>
          </section>
        ))}
      </div>
      {h.data && h.data.rules.length > 0 && <RuleFires rules={h.data.rules} />}
      <Alerts />
    </>
  );
}

// B164: each published codeless rule's fires per day, and a warning when a steady rule went quiet.
function RuleFires({ rules }: { rules: Health["rules"] }) {
  return (
    <section aria-labelledby="h-rules" className="mt-12">
      <h2 id="h-rules" className="text-xl font-semibold">
        Codeless events
      </h2>
      <p className="mt-1 max-w-2xl text-muted-foreground">How often each published rule fired, by day. A rule stops firing when the page it reads changes.</p>
      <ul className="mt-5 grid max-w-4xl gap-6" aria-label="Codeless rules">
        {rules.map((r) => (
          <li key={r.id}>
            <p className="font-medium">
              {r.event} <span className="font-mono text-sm font-normal text-muted-foreground">{r.id}</span>
              {!r.enabled && <span className="ml-2 text-sm font-normal text-muted-foreground">Turned off</span>}
            </p>
            {r.silent && (
              <p role="alert" className="mt-1 text-sm font-medium text-destructive">
                {r.id} fired every day for a week and not once yesterday. The page it reads may have changed. Test it on the live site from Codeless events.
              </p>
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
    <p className="mb-8 text-sm">
      <span className="font-medium tabular-nums">{plural(t.events, "event", "events")}</span> collected, {count(t.beforeConsent)} of them before consent. {plural(t.visitors, "visitor", "visitors")}, counted only once they consent.
    </p>
  );
}

function PathBar({ path, counts }: { path: string; counts: PathCounts }) {
  const parts = Object.entries(counts.statuses).sort(([, a], [, b]) => b - a);
  return (
    <div>
      <p className="mb-1.5 text-sm">
        <span className="font-medium">{path === "browser" ? "Browser" : "Server"}</span> <span className="text-muted-foreground">{count(counts.total)} routed</span>
      </p>
      <div className="flex h-3 overflow-hidden rounded-sm bg-secondary" role="img" aria-label={parts.map(([s, n]) => `${s} ${n}`).join(", ")}>
        {parts.map(([s, n]) => (
          <span key={s} className={tone(s)} style={{ width: `${(n / counts.total) * 100}%` }} />
        ))}
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        {parts.map(([s, n]) => (
          <div key={s} className="flex items-center gap-1.5">
            <span aria-hidden className={`size-2.5 rounded-[2px] ${tone(s)}`} />
            <dt>{s}</dt>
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
    onSuccess: () => toast.success(`Replay queued for ${plural(dead, "dead delivery", "dead deliveries")}. The report is under History`),
    onError: showError,
  });
  if (dead === 0 || !can(ws, "edit")) return null;
  return (
    <Button variant="outline" size="sm" disabled={replay.isPending} onClick={() => replay.mutate()}>
      Replay {plural(dead, "dead delivery", "dead deliveries")}
    </Button>
  );
}

function Alerts() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["alerts", path], queryFn: () => get<{ rules: AlertRule[]; alerts: Alert[] }>(`${path}/alerts`) });
  const remove = useMutation({
    mutationFn: (id: string) => call("DELETE", `${path}/alert-rules/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["alerts", path] }),
    onError: showError,
  });
  const rules = q.data?.rules ?? [];
  const byId = new Map(rules.map((r) => [r.id, r]));
  const open = (q.data?.alerts ?? []).filter((a) => !a.closedAt);

  return (
    <section aria-labelledby="alerts" className="mt-14">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="alerts" className="text-xl font-semibold">
          Alerts
        </h2>
        {can(ws, "edit") && <AlertForm />}
      </div>
      {open.length > 0 && (
        <ul className="mb-6 grid gap-2">
          {open.map((a) => (
            <li key={a.id} className="rounded-md border border-fault/40 bg-fault/6 px-4 py-3">
              <p className="font-medium">{a.message}</p>
              <p className="text-sm text-muted-foreground">
                {byId.get(a.ruleId)?.name}. Raised {ago(a.openedAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {q.error ? (
        <Failed error={q.error} retry={() => q.refetch()} />
      ) : !q.data ? null : rules.length === 0 ? (
        <p className="text-muted-foreground">No alert rules. Add one to hear about dead deliveries or a drop in an event's volume.</p>
      ) : (
        <ul className="divide-y border-y">
          {rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-3 py-3">
              <div>
                <p className="font-medium">{r.name}</p>
                <p className="text-sm text-muted-foreground">
                  {r.kind === "silence" ? `Nothing from ${r.source} in ${r.window}` : `${r.kind === "dead" ? `Dead deliveries to ${r.destination}` : `${r.event} events`} ${r.direction} ${count(r.threshold)} in ${r.window}`}. Tells {[...r.emails, ...(r.slackHint ? [`Slack (…${r.slackHint})`] : [])].join(", ") || "no one yet"}
                </p>
              </div>
              {can(ws, "edit") && (
                <Button variant="ghost" size="sm" onClick={() => remove.mutate(r.id)}>
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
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

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "").trim();
    try {
      await call("POST", `${path}/alert-rules`, {
        name: text("name"),
        kind,
        ...(kind === "dead" ? { destination } : kind === "silence" ? { source } : { event: text("event") }),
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
        <form onSubmit={submit} className="grid gap-4">
          <Field label="Name" name="name" required placeholder="Meta purchases failing" />
          <div className="grid gap-2">
            <Label>Watch</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="dead">Dead deliveries to a destination</SelectItem>
                <SelectItem value="volume">How many times an event arrives</SelectItem>
                <SelectItem value="silence">A source going quiet</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {kind === "silence" ? (
            <div className="grid gap-2">
              <Label>Source</Label>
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
            </div>
          ) : kind === "dead" ? (
            <div className="grid gap-2">
              <Label>Destination</Label>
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
            </div>
          ) : (
            <>
              <Field label="Event" name="event" required placeholder="Order Completed" />
              <div className="grid gap-2">
                <Label>Alert when the count is</Label>
                <Select value={direction} onValueChange={(v) => setDirection(v as typeof direction)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="below">Below the threshold</SelectItem>
                    <SelectItem value="above">Above the threshold</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          {kind === "silence" ? (
            <Field label="Nothing arrives for" name="window" required defaultValue="24h" hint="Such as 6h or 2d" />
          ) : (
            <div className="grid grid-cols-2 gap-4">
              <Field label="Threshold" name="threshold" type="number" min={0} required defaultValue="1" />
              <Field label="Within" name="window" required defaultValue="1h" hint="Such as 15m, 1h or 1d" />
            </div>
          )}
          {me.mail ? (
            <Field label="Email to" name="emails" placeholder="you@shop.example, team@shop.example" />
          ) : (
            <Field label="Email to" name="emails" disabled hint="Email is off on this server. An admin turns it on by setting FW_SMTP_URL and FW_MAIL_FROM. Slack still works." />
          )}
          <Field label="Slack webhook URL" name="slack" type="url" placeholder="https://hooks.slack.com/services/…" hint="Stored sealed. Only its last four characters are shown again." />
          <DialogFooter>
            <Button type="submit">Add alert rule</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, name, hint, ...input }: { label: string; name: string; hint?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={`f-${name}`}>{label}</Label>
      <Input id={`f-${name}`} name={name} {...input} />
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </div>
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
        <p key={w} role="alert" className="mt-2 text-sm font-medium text-destructive">
          {w}
        </p>
      ))}
    </div>
  );
}
