import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  Clock,
  ListChecks,
  MousePointerClick,
  Plus,
  Radio,
  Send,
  type LucideIcon,
} from "lucide-react";
import { PageHeader } from "@/app/shell";
import { PersonalTraits, Problems, UNPLANNED, useProblems, type Plan } from "@/components/event-checks";
import { useEventNames } from "@/components/event-picker";
import { SiteChoice } from "@/components/site-choice";
import { decode, describe, onSite, openSite, source, type Handed } from "@/components/site-rules";
import { SitePage, TrackSomething } from "@/components/track-something";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ago, count, plural } from "@/lib/format";
import { means, ruleId, ruleName, track, type Stage, type Tracked } from "@/lib/tracking";
import { useAsked } from "@/lib/asked";
import { cn } from "@/lib/utils";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";

const STAGE: Record<Stage, { icon: LucideIcon; tone: string; text: (t: Tracked) => string; next?: string }> = {
  missing: {
    icon: CircleDashed,
    tone: "text-muted-foreground",
    text: () => "Nothing catches it yet",
    next: "Set it up",
  },
  unpublished: { icon: Send, tone: "text-draft", text: () => "Starts when you publish" },
  waiting: { icon: Clock, tone: "text-muted-foreground", text: () => "Waiting for the first one" },
  quiet: {
    icon: CircleAlert,
    tone: "text-caution",
    text: (t) => `Stopped, last one ${ago(t.lastSeenAt!)}`,
    next: "Take a look",
  },
  arriving: { icon: Radio, tone: "text-flow", text: (t) => `${count(t.count)} in 30 days` },
};

// B261: everything that is tracked, and where each is on its way from an idea to numbers.
export function TrackingPage() {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const known = useEventNames(30_000);
  const problems = useProblems();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useAsked("track");
  const edit = can(ws, "edit");
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (known.error) return <Failed error={known.error} retry={() => known.refetch()} />;
  if (!draft.data || !known.data) return null;
  const d = draft.data;
  const plan = d.config.plan;
  const change = (fn: (p: Plan) => void) =>
    draft.save.mutate((cfg) => {
      fn(cfg.plan);
      return cfg;
    });
  const list = Object.keys(plan)
    .filter((k) => k !== "*")
    .sort()
    .map((n) => track(n, d, known.data));
  const extra = known.data.filter((e) => e.count > 0 && !(e.name in plan));
  const broken = problems.data?.rules ?? [];
  const wrong = (t: Tracked) => broken.filter((r) => r.event === t.name).length;
  const needs = list.filter(
    (t) => t.stage === "missing" || t.stage === "quiet" || t.stage === "unpublished" || wrong(t),
  );
  const fine = list.filter((t) => !needs.includes(t));
  const rules = Object.keys(d.config.rules).length;

  return (
    <>
      <PageHeader title="Tracking" lede="What people do that you want to know about, and whether it's coming in.">
        {edit && rules > 0 && <TryIt />}
        {edit && (
          <Button onClick={() => setAdding(true)}>
            <Plus /> Track something
          </Button>
        )}
      </PageHeader>
      {edit && <FromSite />}
      <Tabs value={params.get("tab") ?? "events"} onValueChange={(t) => setParams(t === "events" ? {} : { tab: t })}>
        <TabsList className="mb-5">
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="problems">
            Problems
            {broken.length > 0 && (
              <Badge className="ml-1 h-5 min-w-5 rounded-full bg-caution/15 px-1.5 text-caution tabular-nums">
                {broken.length}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="events" className="grid gap-8">
          <Stages list={list} />
          {list.length === 0 && edit && extra.length === 0 && (
            <div className="grid justify-items-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
              <p className="text-lg font-semibold">What would you like to know?</p>
              <p className="max-w-[48ch] text-muted-foreground">
                Who looks at a product, who gets in touch, who buys. Pick one and Olanva walks you through catching it.
              </p>
              <Button onClick={() => setAdding(true)}>
                <Plus /> Track something
              </Button>
            </div>
          )}
          <Group title="Needs you" list={needs} wrong={wrong} edit={edit} />
          <Group title={needs.length ? "All good" : "Your events"} list={fine} wrong={wrong} edit={edit} />
          {extra.length > 0 && (
            <section aria-labelledby="extra">
              <h2 id="extra" className="text-lg font-semibold">
                Also coming in
              </h2>
              <p className="mt-0.5 mb-3 text-sm text-muted-foreground">
                Something already sends these. Add the ones you care about, and Olanva checks them for you.
              </p>
              <ul className="flex flex-wrap gap-2" aria-label="Also coming in">
                {extra.slice(0, 20).map((e) => (
                  <li key={e.name}>
                    <Button
                      variant="outline"
                      size="sm"
                      className="bg-card"
                      disabled={!edit}
                      aria-label={`Add ${e.name}`}
                      onClick={() => change((p) => void (p[e.name] = {}))}
                    >
                      <Plus className="text-muted-foreground" /> {e.name}{" "}
                      <span className="font-normal text-muted-foreground">{count(e.count)}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </TabsContent>
        <TabsContent value="problems">
          <Problems v={problems} />
        </TabsContent>
        <TabsContent value="settings">
          <div className="divide-y rounded-xl border bg-card">
            <section aria-labelledby="unplanned" className="grid gap-3 p-5">
              <div>
                <h2 id="unplanned" className="font-semibold">
                  Events not on your list
                </h2>
                <p className="text-sm text-muted-foreground">
                  What happens when something sends one. Page views always go through.
                </p>
              </div>
              <Select
                value={plan["*"]?.unplanned ?? "allow"}
                disabled={!edit}
                onValueChange={(v) =>
                  change((p) => {
                    const all = { ...p["*"] };
                    if (v === "allow") delete all.unplanned;
                    else all.unplanned = v as "flag" | "block";
                    if (Object.keys(all).length) p["*"] = all;
                    else delete p["*"];
                  })
                }
              >
                <SelectTrigger aria-label="Events not on your list" className="w-full max-w-md">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(UNPLANNED).map(([k, label]) => (
                    <SelectItem key={k} value={k}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </section>
            <section aria-labelledby="personal" className="grid gap-3 p-5">
              <div>
                <h2 id="personal" className="font-semibold">
                  Personal details about people
                </h2>
                <p className="max-w-[62ch] text-sm text-muted-foreground">
                  Kept encrypted for each person, so erasing someone makes them unreadable for good. Email, phone, name,
                  address, IP and user ids always are.
                </p>
              </div>
              <PersonalTraits
                traits={(plan["*"]?.personal ?? []).filter((x) => x.startsWith("traits.")).map((x) => x.slice(7))}
                edit={edit}
                change={change}
              />
            </section>
          </div>
        </TabsContent>
      </Tabs>
      {edit && <TrackSomething open={adding} onOpenChange={setAdding} />}
    </>
  );
}

// The three steps every event goes through, with how many are at each. It is the page's map.
function Stages({ list }: { list: Tracked[] }) {
  const caught = list.filter((t) => t.stage !== "missing").length;
  const arriving = list.filter((t) => t.stage === "arriving").length;
  const steps = [
    { n: list.length, title: "On your list", text: "What you decided to track" },
    { n: caught, title: "Caught", text: "By a click, a page, an app or code" },
    { n: arriving, title: "Coming in", text: "In your numbers and your tools" },
  ];
  return (
    <ol
      aria-label="From idea to numbers"
      className="grid gap-px overflow-hidden rounded-xl border bg-border sm:grid-cols-3"
    >
      {steps.map((s, i) => {
        const all = list.length > 0 && s.n === list.length;
        return (
          <li key={s.title} className="relative flex items-center gap-4 bg-card px-5 py-4">
            <span
              className={cn(
                "font-display text-3xl leading-none font-semibold tracking-tight tabular-nums",
                s.n === 0 && "text-muted-foreground",
              )}
            >
              {s.n}
            </span>
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 font-medium">
                {s.title}
                {all && i > 0 && <Check className="size-4 text-flow" aria-label="All of them" />}
              </span>
              <span className="block text-sm text-muted-foreground">{s.text}</span>
            </span>
            {i < 2 && (
              <span
                aria-hidden
                className="absolute -right-3 z-10 grid size-6 place-items-center rounded-full border bg-background text-muted-foreground max-sm:hidden"
              >
                <ArrowRight className="size-3.5" />
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Group({
  title,
  list,
  wrong,
  edit,
}: {
  title: string;
  list: Tracked[];
  wrong: (t: Tracked) => number;
  edit: boolean;
}) {
  if (!list.length) return null;
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      <ul aria-label={title} className="divide-y overflow-hidden rounded-xl border bg-card">
        {list.map((t) => {
          const s = STAGE[t.stage];
          const bad = wrong(t);
          return (
            <li key={t.name}>
              <Link
                to={`${encodeURIComponent(t.name)}${t.stage === "missing" && edit ? "?setup" : ""}`}
                className="group flex items-center gap-4 px-5 py-3.5 transition-colors duration-150 outline-none hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-sm:flex-wrap"
              >
                {bad > 0 ? (
                  <CircleAlert className="size-5 shrink-0 text-caution" aria-hidden />
                ) : (
                  <s.icon className={cn("size-5 shrink-0", s.tone)} aria-hidden />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{t.name}</span>
                  <span className="block text-sm text-muted-foreground">
                    {means(t.name) ??
                      (t.rules[0] ? describe(t.rules[0][1].trigger, ruleName(t.rules[0][0])) : "Your own event")}
                  </span>
                </span>
                <span className="text-right text-sm max-sm:basis-full max-sm:pl-9 max-sm:text-left">
                  <span className={cn("block", t.stage === "arriving" ? "" : s.tone)}>{s.text(t)}</span>
                  {bad > 0 ? (
                    <span className="block text-caution">{plural(bad, "problem")}</span>
                  ) : (
                    t.stage === "arriving" && (
                      <span className="block text-muted-foreground">latest {ago(t.lastSeenAt!)}</span>
                    )
                  )}
                </span>
                {s.next && edit ? (
                  <span className="rounded-md border bg-background px-3 py-1.5 text-sm font-medium transition-colors group-hover:border-primary/40">
                    {s.next}
                  </span>
                ) : (
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground max-sm:hidden" aria-hidden />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// B163: what the draft's rules would send on a page, without sending it.
export function TryIt() {
  const { path } = useWorkspace();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <MousePointerClick /> Try it on your site
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Try it on your site</DialogTitle>
          <DialogDescription>
            Use your site as a visitor would, and see what would be sent. Nothing really is.
          </DialogDescription>
        </DialogHeader>
        <SitePage
          action="Try it there"
          hint="Opens in a new tab. The link works once, for 10 minutes."
          onOpen={async (url) => (await openSite(path, { mode: "test", url })) && setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

// B167: what was picked on the site, handed over in this page's fragment. It joins the draft only
// when the signed-in editor adds it here.
function FromSite() {
  const draft = useDraft();
  const navigate = useNavigate();
  const [handed, setHanded] = useState<Handed | null>(null);
  const [site, setSite] = useState("");
  // Read once, then taken out of the address.
  useEffect(() => {
    const take = () => {
      const h = decode(window.location.hash);
      if (!h) return;
      setHanded(h);
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
    };
    take();
    addEventListener("hashchange", take);
    return () => removeEventListener("hashchange", take);
  }, []);
  if (!handed) return null;
  // Only the site chosen here, as one button is often on several.
  const rule = { ...handed.rule, trigger: onSite(handed.rule.trigger, site) };
  const details = Object.entries(rule.properties);
  return (
    <section
      aria-label="Picked on your site"
      className="mb-8 flex animate-in flex-wrap items-center gap-x-6 gap-y-4 rounded-xl border-2 border-draft/50 bg-card p-5 duration-300 ease-out fade-in slide-in-from-top-2"
    >
      <MousePointerClick className="size-7 shrink-0 text-draft" aria-hidden />
      <div className="min-w-0 flex-1 basis-72">
        <h2 className="text-lg font-semibold">Got it. Track it as {rule.event}?</h2>
        <p className="mt-0.5">{describe(rule.trigger, ruleName(handed.id))}.</p>
        {details.length > 0 && (
          <p className="mt-1 text-sm text-muted-foreground">
            With {details.map(([k, x]) => `${k} from ${source(x)}`).join(", and ")}.
          </p>
        )}
      </div>
      <SiteChoice value={site} onChange={setSite} />
      <div className="flex gap-2">
        <Button type="button" variant="ghost" onClick={() => setHanded(null)}>
          Discard
        </Button>
        <Button
          type="button"
          disabled={draft.save.isPending}
          onClick={() =>
            draft.save.mutate(
              (cfg) => {
                cfg.rules[ruleId(handed.id, Object.keys(cfg.rules))] = rule;
                return cfg;
              },
              {
                onSuccess: () => {
                  setHanded(null);
                  void navigate(encodeURIComponent(rule.event));
                },
              },
            )
          }
        >
          <ListChecks /> Add it
        </Button>
      </div>
    </section>
  );
}
