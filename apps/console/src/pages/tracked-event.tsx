import { useEffect, useRef, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ArrowLeft, Check, Plus, Trash2, TriangleAlert } from "lucide-react";
import { PageHeader } from "@/app/shell";
import { Confirm } from "@/components/confirm";
import { Details, ON_VIOLATION, Problems, useProblems } from "@/components/event-checks";
import { useEventNames } from "@/components/event-picker";
import { describe, source } from "@/components/site-rules";
import { TrackSomething } from "@/components/track-something";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { Config, Draft, PlanEntry } from "@/lib/api";
import { ago, count, sentence, sourceName } from "@/lib/format";
import { arrival, means, track, type Tracked } from "@/lib/tracking";
import { ruleName } from "@/lib/format";
import { useReach } from "@/lib/reach";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";
import { useCatalogue } from "@/lib/tools";
import { useSources } from "@/lib/sources";
import { TryIt } from "@/components/try-it";
import { lost } from "@/lib/missing";

// B261: one event's whole way, from what a person does to the tools that hear of it.
export function TrackedEventPage() {
  const { ws } = useWorkspace();
  const { event = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const draft = useDraft();
  const known = useEventNames(5_000);
  const problems = useProblems();
  const edit = can(ws, "edit");
  const setup = params.has("setup");
  if (lost(draft)) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (lost(known)) return <Failed error={known.error} retry={() => known.refetch()} />;
  if (!draft.data || !known.data) return null;
  const d = draft.data;
  const t = track(event, d, known.data);
  const change = (fn: (c: Config) => void) =>
    draft.save.mutate((cfg) => {
      fn(cfg);
      return cfg;
    });
  const entry = d.config.plan[event];
  const plan = (fn: (e: PlanEntry) => void) => change((c) => fn((c.plan[event] ??= {})));
  const open = (on: boolean) => setParams(on ? { setup: "" } : {}, { replace: true });
  const broken = problems.data?.rules.some((r) => r.event === event);

  return (
    <>
      <Link
        to=".."
        relative="path"
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden /> Tracking
      </Link>
      <PageHeader title={event} {...(means(event) && { lede: `${means(event)}.` })}>
        {edit && !entry && (
          <Button onClick={() => plan(() => {})}>
            <Plus /> Add to your list
          </Button>
        )}
        {edit && entry && (
          <Confirm
            title={`Stop tracking ${event}?`}
            description={
              t.rules.length
                ? "What catches it on your site goes too. Past events stay."
                : "It leaves your list. Past events stay."
            }
            action="Remove"
            onConfirm={() => {
              change((c) => {
                delete c.plan[event];
                for (const [id] of t.rules) delete c.rules[id];
              });
              void navigate("..", { relative: "path" });
            }}
          >
            <Button variant="ghost" className="text-muted-foreground hover:text-destructive">
              <Trash2 /> Remove
            </Button>
          </Confirm>
        )}
      </PageHeader>

      <Way t={t} d={d} edit={edit} setUp={() => open(true)} />

      <div className="mt-8 grid items-start gap-6">
        {broken && (
          <section aria-labelledby="wrong">
            <h2 id="wrong" className="mb-3 text-lg font-semibold">
              Something&apos;s not right
            </h2>
            <Problems v={problems} event={event} />
          </section>
        )}
        {(t.rules.length > 0 || t.stage !== "missing") && (
          <Panel
            id="caught"
            title="How it's caught"
            action={
              edit && (
                <div className="flex flex-wrap gap-2">
                  {t.rules.length > 0 && <TryIt />}
                  <Button variant="outline" onClick={() => open(true)}>
                    <Plus /> Another way
                  </Button>
                </div>
              )
            }
          >
            <ul className="divide-y rounded-lg border" aria-label="How it's caught">
              {t.rules.map(([id, r]) => {
                const warning = d.warnings.find((w) => w.item === `rules.${id}`);
                const details = Object.entries(r.properties);
                return (
                  <li key={id} className="grid gap-2 px-4 py-3">
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className={cn("font-medium", !r.enabled && "text-muted-foreground")}>
                          {describe(r.trigger, ruleName(id))}
                        </p>
                        {details.length > 0 && (
                          <p className="text-sm text-muted-foreground">
                            Sends {details.map(([k, x]) => `${k} from ${source(x)}`).join(", ")}
                          </p>
                        )}
                        {"selector" in r.trigger && (
                          <p className="truncate font-mono text-xs text-muted-foreground">{r.trigger.selector}</p>
                        )}
                      </div>
                      <Switch
                        checked={r.enabled}
                        disabled={!edit}
                        onCheckedChange={(on) => change((c) => void (c.rules[id]!.enabled = on))}
                        aria-label={`${ruleName(id)} is on`}
                        className="mt-1"
                      />
                      {edit && (
                        <Confirm
                          title={`Remove ${ruleName(id)}?`}
                          description="It stops once you publish."
                          action="Remove"
                          onConfirm={() => change((c) => void delete c.rules[id])}
                        >
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Remove ${ruleName(id)}`}
                            className="text-muted-foreground"
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        </Confirm>
                      )}
                    </div>
                    {warning && (
                      <Alert className="border-caution/40 bg-caution-soft">
                        <TriangleAlert className="text-caution" />
                        <AlertDescription className="text-foreground">{warning.message}</AlertDescription>
                      </Alert>
                    )}
                  </li>
                );
              })}
              {t.sources.map((s) => (
                <li key={s} className="flex items-center gap-2 px-4 py-3">
                  <span className="size-2 rounded-full bg-flow" aria-hidden />
                  <Senders names={[s]} among={t.sources} />
                </li>
              ))}
              {!t.rules.length && !t.sources.length && (
                <li className="px-4 py-3 text-muted-foreground">Nothing yet.</li>
              )}
            </ul>
          </Panel>
        )}
        {entry && (
          <Panel
            id="details"
            title="What it should carry"
            lede="Details worth having each time, such as the price. Olanva tells you when one is missing or wrong."
          >
            <Details name={event} entry={entry} edit={edit} change={plan} />
            <div className="mt-5 grid max-w-sm gap-2 border-t pt-5">
              <Label htmlFor="broken">When something is missing or wrong</Label>
              <Select
                value={entry.onViolation ?? "flag"}
                disabled={!edit}
                onValueChange={(v) => plan((e) => void (e.onViolation = v as "flag" | "block"))}
              >
                <SelectTrigger id="broken" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(ON_VIOLATION).map(([k, label]) => (
                    <SelectItem key={k} value={k}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </Panel>
        )}
      </div>
      {edit && <TrackSomething open={setup} onOpenChange={open} event={event} />}
    </>
  );
}

// Three stops joined by a line that is drawn as far as the event has come.
function Way({ t, d, edit, setUp }: { t: Tracked; d: Draft; edit: boolean; setUp: () => void }) {
  const modules = useCatalogue().data ?? [];
  const reach = useReach().data;
  const tools = Object.entries(d.config.destinations).flatMap(([key, x]) => {
    const module = modules.find((m) => m.name === x.module);
    if (!module || !x.enabled) return [];
    const a = arrival(x, module, t.name);
    const got = reach?.cells.find((c) => c.event === t.name && c.destination === key);
    return a.as
      ? [
          {
            key,
            title: module.title,
            as: a.as,
            batch: a.batch,
            got,
            soon: d.changes.some((c) => c.item === `destinations.${key}` && c.change === "added"),
          },
        ]
      : [];
  });
  const caught = t.stage !== "missing";
  const live = tools.some((x) => !x.soon);
  const coming = t.stage === "arriving";
  // The first one landing while someone watches is worth a moment.
  const waited = useRef(false);
  const first = coming && waited.current;
  useEffect(() => {
    if (!t.count) waited.current = true;
  }, [t.count]);
  return (
    <ol aria-label="Where it is" className="grid rounded-xl border bg-card px-6 py-6 md:grid-cols-3">
      <Stop title="Caught" done={caught} reached={caught} line={caught && t.count > 0}>
        {!caught ? (
          <>
            <p>Nothing catches it yet.</p>
            {edit && (
              <Button className="mt-3" onClick={setUp}>
                Set it up
              </Button>
            )}
          </>
        ) : t.rules.some(([, r]) => r.enabled) ? (
          <p>{describe(...(([id, r]) => [r.trigger, ruleName(id)] as const)(t.rules.find(([, r]) => r.enabled)!))}</p>
        ) : (
          <Senders names={t.sources} />
        )}
      </Stop>
      <Stop title="Coming in" done={coming} reached={caught} line={coming && live} pop={first}>
        {t.stage === "missing" ? (
          <p className="text-muted-foreground">Once something catches it.</p>
        ) : t.stage === "unpublished" ? (
          <p>
            <span className="font-medium text-draft">Publish your changes</span> to start. The bar is at the bottom.
          </p>
        ) : t.stage === "waiting" ? (
          <>
            <p className="font-medium">Waiting for the first one</p>
            <p className="text-muted-foreground">Do it yourself on your site. It shows here within seconds.</p>
          </>
        ) : (
          <>
            <p role="status" className="flex items-baseline gap-1.5">
              <span className="font-display text-2xl leading-none font-semibold">{count(t.count)}</span> in 30 days
            </p>
            <p className={cn(t.stage === "quiet" ? "text-caution" : "text-muted-foreground")}>
              {t.stage === "quiet" ? "Stopped, last one" : "Latest"} {ago(t.lastSeenAt!)}.{" "}
              <Link
                to={`../../events?name=${encodeURIComponent(t.name)}`}
                relative="path"
                className="text-foreground underline underline-offset-4"
              >
                See them
              </Link>
            </p>
          </>
        )}
      </Stop>
      <Stop title="In your tools" done={coming && live} reached={coming}>
        {tools.length ? (
          <ul className="grid gap-1" aria-label="Tools that get it">
            {tools.slice(0, 6).map((x) => (
              <li key={x.key}>
                <Link
                  to={`../../flow?${new URLSearchParams({ event: t.name, to: x.key })}`}
                  relative="path"
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {x.title}
                </Link>
                {(x.as !== t.name || x.soon) && (
                  <span className="text-muted-foreground">
                    {x.as !== t.name && ` as ${x.as}`}
                    {x.soon && ", once published"}
                  </span>
                )}
                {x.got && !x.batch && (
                  <span className={cn("block text-xs", x.got.failed ? "text-fault" : "text-muted-foreground")}>
                    {x.got.failed
                      ? `${count(x.got.failed)} failed this week`
                      : `${count(x.got.sent)} got there this week`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <>
            <p className="text-muted-foreground">No tool gets it yet. It still counts in your numbers.</p>
            <Link
              to="../../flow"
              relative="path"
              className="mt-1 inline-block font-medium underline underline-offset-4"
            >
              Send it to a tool
            </Link>
          </>
        )}
      </Stop>
    </ol>
  );
}

// Who sends it, by what they are. The source's own name is for telling two of a kind apart.
function Senders({ names, among = [] }: { names: string[]; among?: string[] }) {
  const q = useSources();
  const sources = q.data ?? [];
  const word = (n: string) => {
    const s = sources.find((x) => x.name === n);
    if (s?.type === "browser") return "your website";
    if (s?.type === "server") return "your server";
    // Our own words, such as A file, go on inside a sentence. A name someone gave stays as it is.
    const known = sourceName(n);
    return known === n ? n : known.replace(/^./, (c) => c.toLowerCase());
  };
  const words = [...new Set(names.map(word))];
  if (q.isPending) return <Skeleton className="h-5 w-40" />;
  const two = names.length === 1 && among.filter((n) => word(n) === words[0]).length > 1;
  return (
    <p>
      {sentence(new Intl.ListFormat("en").format(words))} {words.length > 1 ? "send" : "sends"} it
      {two && <span className="text-muted-foreground">, as {names[0]}</span>}
    </p>
  );
}

function Stop({
  title,
  done,
  reached,
  line = false,
  pop = false,
  children,
}: {
  title: string;
  done: boolean;
  reached: boolean;
  line?: boolean;
  pop?: boolean;
  children: ReactNode;
}) {
  return (
    <li className="group relative pb-6 pl-10 last:pb-0 md:pt-11 md:pr-6 md:pb-0 md:pl-0">
      <span
        aria-hidden
        className="absolute top-3 bottom-[-0.75rem] left-3 w-0.5 bg-border group-last:hidden md:top-3 md:right-0 md:bottom-auto md:left-3 md:h-0.5 md:w-full"
      >
        <span
          className={cn(
            "block size-full origin-top bg-flow transition-transform duration-500 ease-out md:origin-left",
            line ? "scale-100" : "scale-y-0 md:scale-x-0 md:scale-y-100",
          )}
        />
      </span>
      <span
        aria-hidden
        className={cn(
          "absolute top-0 left-0 z-10 grid size-6 place-items-center rounded-full border-2 bg-card transition-colors duration-300",
          done ? "border-flow bg-flow text-flow-foreground" : reached ? "border-draft" : "border-border",
          pop && "animate-pop",
        )}
      >
        {done ? (
          <Check className="size-3.5" strokeWidth={3} />
        ) : (
          reached && <span className="size-2 animate-pulse rounded-full bg-draft motion-reduce:animate-none" />
        )}
      </span>
      <h2 className="mb-1 font-semibold">{title}</h2>
      <div className="text-sm leading-relaxed">{children}</div>
    </li>
  );
}

function Panel({
  id,
  title,
  lede,
  action,
  children,
}: {
  id: string;
  title: string;
  lede?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-card p-5 md:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id={id} className="text-lg font-semibold">
            {title}
          </h2>
          {lede && <p className="mt-0.5 max-w-[62ch] text-sm text-muted-foreground">{lede}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
