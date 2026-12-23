import { useMutation, useQuery } from "@tanstack/react-query";
import { HeartPulse, ShieldAlert, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Week, tone } from "@/components/week";
import { type Health, type MatchShares, type PathCounts, type Traffic, call, get } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago, count, deliveries, heldBecause, plural, sentence, statusWord } from "@/lib/format";
import { ruleName } from "@/lib/tracking";
import { Failed, can, showError, useWorkspace } from "@/lib/workspace";
import { Alerts } from "@/pages/health/alerts";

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
