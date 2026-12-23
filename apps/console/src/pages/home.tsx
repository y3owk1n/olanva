import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Check, Circle, Send } from "lucide-react";
import { Reveal } from "@/components/reveal";
import { Attention } from "@/components/attention";
import { CopyButton } from "@/components/copy-button";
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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/app/shell";
import { RouteMap } from "@/pages/route-map";
import { useSources } from "@/pages/sources";
import { Numbers } from "@/components/numbers";
import { AlsoSells, SidePicker } from "@/components/kind-picker";
import { usePerformance, whatChanged, type Side } from "@/lib/insights";
import { call, get, type Checklist, type ChecklistItem } from "@/lib/api";
import { ago, when } from "@/lib/format";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

const PLATFORMS = {
  auto: "Detect from the site",
  nextjs: "Next.js",
  vercel: "Vercel",
  netlify: "Netlify",
  cloudflare: "Cloudflare",
  nginx: "nginx",
  caddy: "Caddy",
};

export function Home() {
  const { ws, path } = useWorkspace();
  const list = useQuery({
    queryKey: ["checklist", path],
    queryFn: () => get<Checklist>(`${path}/checklist`),
    refetchInterval: 15_000,
  });
  const c = list.data;
  const [side, setSide] = useState<Side>("shop");
  const week = usePerformance("7", "last", side);
  // B250: once the shop has visitors or sales, its numbers lead.
  const p =
    week.data && (week.data.totals.visitors || week.data.totals.orders || week.data.views.length > 1)
      ? week.data
      : undefined;
  const numbers = p && (
    <div className="mb-8">
      <AlsoSells also={p.also} />
      {p.views.length > 1 && (
        <div className="mb-3">
          <SidePicker views={p.views} side={side} onChange={setSide} />
        </div>
      )}
      <Numbers
        p={p}
        faded={week.isPlaceholderData}
        height="h-48"
        footer={
          <Link
            to={`performance?days=7${side === "leads" ? "&view=leads" : ""}`}
            className="text-sm font-medium text-foreground underline underline-offset-4"
          >
            See what brought them
          </Link>
        }
      />
    </div>
  );
  // Setup finishing while the page is open gets one quiet moment.
  const unfinished = useRef(false);
  const justDone = !!c?.complete && unfinished.current;
  useEffect(() => {
    if (c && !c.complete) unfinished.current = true;
  }, [c]);
  if (list.error) return <Failed error={list.error} retry={() => list.refetch()} />;
  if (!c) return null;

  // B174: once complete the checklist leaves the home screen. What stops being true comes back as a warning.
  if (c.complete) {
    const warnings = c.items.filter((i) => !i.ok);
    return (
      <>
        <PageHeader title={ws.name} lede={(p && whatChanged(p)) ?? "Setup is complete."} />
        {justDone && (
          <div
            role="status"
            className="mb-8 flex animate-in items-center gap-4 rounded-xl border border-flow/30 bg-flow-soft px-5 py-4 duration-500 fade-in slide-in-from-top-2"
          >
            <span className="grid size-10 shrink-0 animate-pop place-items-center rounded-full bg-flow text-flow-foreground">
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M5 12.5l4.5 4.5L19 7" pathLength={1} strokeDasharray="1" className="animate-draw" />
              </svg>
            </span>
            <div>
              <p className="font-semibold">Tracking is set up</p>
              <p className="text-sm text-muted-foreground">
                Every step is done. Your events now flow to each tool below.
              </p>
            </div>
          </div>
        )}
        <Attention warnings={warnings} numbers={p} quiet={!justDone} />
        {numbers}
        <RouteMap />
      </>
    );
  }

  // What they do first comes first.
  const order = ["standard", "tested", "published", "consent"];
  const half = (h: ChecklistItem["half"]) =>
    c.items.filter((i) => i.half === h).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return (
    <>
      {p ? (
        <>
          <PageHeader title={ws.name} lede={whatChanged(p) ?? "Your last 7 days."} />
          <Attention numbers={p} />
          {numbers}
          <h2 className="mt-12 text-xl font-semibold">Set up tracking</h2>
          <p className="mt-1 mb-5 text-muted-foreground">Each step ticks itself when Olanva sees it happen.</p>
        </>
      ) : (
        <>
          <PageHeader title="Set up tracking" lede="Each step ticks itself when Olanva sees it happen." />
          <Attention />
        </>
      )}
      <NextStep items={c.items} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section aria-labelledby="mkt" className="rounded-xl border bg-card p-5">
          <h2 id="mkt" className="text-lg font-semibold">
            Your part
          </h2>
          <p className="mt-0.5 mb-5 text-sm text-muted-foreground">Done here in Olanva.</p>
          <Steps items={half("marketer")} edit={can(ws, "edit")} />
        </section>
        <section aria-labelledby="eng" className="rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="eng" className="text-lg font-semibold">
                Your developer&apos;s part
              </h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Done on the site. Send them a link with everything they need.
              </p>
            </div>
            {can(ws, "edit") && <SendToEngineer />}
          </div>
          <div className="mt-5">
            <Steps items={half("engineer")} fold />
          </div>
        </section>
      </div>
      <div className="mt-12">
        <RouteMap />
      </div>
    </>
  );
}

// A developer's step folds its how-to away, so the list reads at a glance.
// The marketer's next step, as one action, with how far setup has come.
// Add the site and its tag, track something, add a tool, test it, publish it, then consent. After that they wait on the developer.
type Next = { title: string; why: string; action?: string; to?: string };
const SITE: Next = {
  title: "Add your website",
  why: "Everything starts with your site's visits. Add it, then put its tag on your pages.",
  action: "Add your website",
  to: "sources",
};
const TAG: Next = {
  title: "Put the tag on your site",
  why: "One line on every page, and visits start to show. Paste it yourself, or send your developer the link below.",
  action: "Get the tag",
  to: "sources",
};
const TRACK: Next = {
  title: "Track what matters",
  why: "Pick what you want to know, such as who adds to their cart or gets in touch. Olanva walks you through catching it.",
  action: "Track something",
  to: "tracking",
};
const ADD: Next = {
  title: "Add your first tool",
  why: "Pick where your events should go, such as Meta or Google Analytics.",
  action: "Add a destination",
  to: "destinations",
};
const NEXT: Record<string, Next> = {
  tested: {
    title: "Send a test",
    why: "Open your destination and send a test. You see the tool's answer before anything goes live.",
    action: "Open destinations",
    to: "destinations",
  },
  published: {
    title: "Turn a destination on",
    why: "Your destinations are off. Switch one on and publish to start sending.",
    action: "Open destinations",
    to: "destinations",
  },
  consent: {
    title: "Connect your consent banner",
    why: "Events reach a tool only for visitors who agreed to it.",
    action: "Set up consent",
    to: "consent",
  },
};

function NextStep({ items }: { items: ChecklistItem[] }) {
  const { ws } = useWorkspace();
  const draft = useDraft();
  const sources = useSources();
  const done = items.filter((i) => i.done).length;
  const mine = ["tested", "published", "consent"].map((id) => items.find((i) => i.id === id)).find((i) => i && !i.done);
  const anyDestination = Object.keys(draft.data?.config.destinations ?? {}).length > 0;
  // A destination change waiting in the draft makes publishing the step, from the bar below.
  const waiting = draft.data?.changes.some((c) => c.item.startsWith("destinations."));
  const publish: Next = {
    title: "Publish your destination",
    why: "It waits in your draft. Review it in the bar below, then publish to start sending.",
  };
  if (!draft.data || !sources.data) return null;
  // Only an owner adds a website, so anyone else is told who does.
  const site = can(ws, "manage")
    ? SITE
    : {
        title: SITE.title,
        why: "Everything starts with your site's visits. Ask a workspace owner to add it in Sources.",
      };
  const open = (id: string) => items.some((i) => i.id === id && !i.done);
  const web = sources.data.find((s) => s.type === "browser");
  // Once something is on the list, its own page says what it waits for.
  const planned = Object.keys(draft.data.config.plan).some((k) => k !== "*");
  const step = !web
    ? site
    : open("page") && !web.everSent
      ? { ...TAG, to: `sources/${web.id}` }
      : open("standard") && !planned
        ? TRACK
        : !anyDestination
          ? ADD
          : mine?.id === "published" && waiting
            ? publish
            : mine && NEXT[mine.id];
  return (
    <section
      aria-label="Next step"
      className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-4 rounded-xl bg-panel px-5 py-5 text-panel-foreground md:px-6"
    >
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-sm opacity-75">
          {done} of {items.length} steps done
        </p>
        <Progress
          value={(done / items.length) * 100}
          aria-label="Setup progress"
          className="mt-2 mb-4 h-1.5 max-w-sm bg-white/15 [&>*]:bg-flow [&>*]:duration-700 [&>*]:ease-out"
        />
        <h2 key={step?.title} className="animate-in text-xl font-semibold duration-300 fade-in slide-in-from-bottom-1">
          {step ? step.title : "Your part is done"}
        </h2>
        <p className="mt-1 text-sm opacity-80">
          {step
            ? step.why
            : "The rest happens on your site. Send your developer the link, and each step ticks as their changes go live."}
        </p>
      </div>
      {step?.to && can(ws, "edit") && (
        <Button asChild variant="secondary" size="lg">
          <Link to={step.to}>{step.action}</Link>
        </Button>
      )}
    </section>
  );
}

// A step that ticks while the page is open pops its mark. Steps already done stay still.
// Where the marketer does each of their steps.
const WHERE: Record<string, { to: string; label: string }> = {
  standard: { to: "tracking", label: "Open Tracking" },
  consent: { to: "consent", label: "Pick your banner" },
  tested: { to: "destinations", label: "Open Destinations" },
  published: { to: "destinations", label: "Open Destinations" },
};

function Steps({ items, fold = false, edit = false }: { items: ChecklistItem[]; fold?: boolean; edit?: boolean }) {
  const was = useRef<Set<string>>(undefined);
  const fresh = new Set(was.current ? items.filter((i) => i.done && !was.current!.has(i.id)).map((i) => i.id) : []);
  useEffect(() => {
    was.current = new Set(items.filter((i) => i.done).map((i) => i.id));
  });
  return (
    <ol className="relative grid gap-0">
      {items.map((i, n) => (
        <li key={i.id} className="relative flex gap-4 pb-6 last:pb-0">
          {n < items.length - 1 && (
            <span
              aria-hidden
              className={cn(
                "absolute top-7 bottom-1 left-[11px] w-0.5 transition-colors duration-500",
                i.done ? "bg-flow" : "bg-border",
              )}
            />
          )}
          {i.done ? (
            <Check
              className={cn(
                "relative size-6 shrink-0 rounded-full bg-flow p-1 text-flow-foreground",
                fresh.has(i.id) && "animate-pop",
              )}
              aria-label="Done"
            />
          ) : (
            <Circle className="relative size-6 shrink-0 text-input" strokeWidth={2.5} aria-label="Not yet" />
          )}
          <div className="min-w-0">
            <p className={i.done ? "font-medium" : "font-medium text-foreground"}>{i.title}</p>
            {i.missing &&
              (fold ? (
                <Reveal label="How" className="mt-1">
                  <p className="mt-1 text-sm text-muted-foreground">{i.missing}</p>
                </Reveal>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">{i.missing}</p>
              ))}
            {edit && !i.done && WHERE[i.id] && (
              <Link
                to={WHERE[i.id]!.to}
                className="mt-1.5 inline-block text-sm font-medium underline underline-offset-4"
              >
                {WHERE[i.id]!.label}
              </Link>
            )}
            {i.done && i.lastSeenAt && (
              <p className="mt-1 text-sm text-muted-foreground">Last seen {ago(i.lastSeenAt)}</p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

// B171: a link to the install page with the keys and the platform's snippet filled in.
export function SendToEngineer() {
  const { path } = useWorkspace();
  const [platform, setPlatform] = useState("auto");
  const [link, setLink] = useState<{ url: string; platform: string | null; expiresAt: string }>();
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    try {
      setLink(await call("POST", `${path}/install-links`, platform === "auto" ? {} : { platform }));
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={(o) => !o && setLink(undefined)}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Send aria-hidden />
          Send to developer
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send the install steps</DialogTitle>
          <DialogDescription>
            Anyone with the link can see the install steps and write keys for 7 days. It holds no secrets.
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <Field>
            <FieldLabel htmlFor="install-url">Install page</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="install-url"
                readOnly
                value={link.url}
                onFocus={(e) => e.currentTarget.select()}
                className="font-mono text-xs"
              />
              <InputGroupAddon align="inline-end">
                <CopyButton value={link.url} label={"Copy the link"} />
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription>
              {link.platform
                ? `Filled in for ${PLATFORMS[link.platform as keyof typeof PLATFORMS] ?? link.platform}.`
                : "The platform was not detected, so the page shows every platform."}{" "}
              Works until {when(link.expiresAt)}.
            </FieldDescription>
          </Field>
        ) : (
          <>
            <Field>
              <FieldLabel htmlFor="platform">Site platform</FieldLabel>
              <Select value={platform} onValueChange={setPlatform}>
                <SelectTrigger id="platform" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(PLATFORMS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <DialogFooter>
              <Button onClick={create} disabled={busy}>
                Create link
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
