import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  AppWindow,
  ArrowLeft,
  ChevronRight,
  CodeXml,
  MousePointerClick,
  Plug,
  Tags,
  type LucideIcon,
} from "lucide-react";
import { CopyButton } from "@/components/copy-button";
import { useEventNames } from "@/components/event-picker";
import { openSite, RuleForm } from "@/components/site-rules";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { CodelessRule, PlanEntry } from "@/lib/api";
import { count, homeOf } from "@/lib/format";
import { COMMON, FROM_BACKEND, means, ruleId } from "@/lib/tracking";
import { useDraft, useWorkspace } from "@/lib/workspace";
import { useSources } from "@/pages/sources";

type Way = "point" | "page" | "app" | "developer" | "gtm" | "hand";
const NAME = /^\S(.{0,198}\S)?$/;

const WAYS: { id: Way; icon: LucideIcon; title: string; text: string }[] = [
  {
    id: "point",
    icon: MousePointerClick,
    title: "Click it on your site",
    text: "Open your site and click the button, link or form. No code.",
  },
  { id: "page", icon: AppWindow, title: "When a page opens", text: "Such as a thank-you page. No code." },
  { id: "app", icon: Plug, title: "From an app you use", text: "Your shop, CRM or form tool sends it." },
  { id: "developer", icon: CodeXml, title: "Ask a developer", text: "Copy a message with all they need." },
  { id: "gtm", icon: Tags, title: "From Google Tag Manager", text: "If your site already sends it there. No code." },
];

// B261: from what a marketer wants to know to something that catches it, one question at a time.
// event skips the first question. Adding it opens the event's own page.
export function TrackSomething({
  open,
  onOpenChange,
  event: given,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  event?: string;
}) {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<string>();
  const [way, setWay] = useState<Way>();
  const event = given ?? chosen;
  const close = (to?: string) => {
    onOpenChange(false);
    setChosen(undefined);
    setWay(undefined);
    if (to) void navigate(to);
  };
  const plan = draft.data?.config.plan ?? {};
  const page = event && `/w/${ws.id}/tracking/${encodeURIComponent(event)}`;

  const save = (rule?: { name: string; rule: CodelessRule }) =>
    draft.save.mutateAsync((cfg) => {
      cfg.plan[event!] ??= {};
      if (rule) cfg.rules[ruleId(rule.name, Object.keys(cfg.rules))] = rule.rule;
      return cfg;
    });
  // A failed save has said why, and what was filled in stays.
  const add = (rule?: { name: string; rule: CodelessRule }, to = page) =>
    void save(rule).then(
      () => close(to),
      () => {},
    );
  const back = way ? () => setWay(undefined) : !given && chosen ? () => setChosen(undefined) : undefined;

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          {back && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 self-start text-muted-foreground"
              onClick={back}
            >
              <ArrowLeft /> Back
            </Button>
          )}
          <DialogTitle className="text-xl">
            {!event
              ? "What do you want to know about?"
              : !way
                ? "How should we catch it?"
                : (WAYS.find((w) => w.id === way)?.title ?? "Set it by hand")}
          </DialogTitle>
          <DialogDescription>
            {!event ? "Something people do, on your site or after." : (means(event) ?? event)}
          </DialogDescription>
        </DialogHeader>
        <div key={`${event} ${way}`} className="animate-in duration-200 ease-out fade-in slide-in-from-right-2">
          {!event ? (
            <What taken={Object.keys(plan)} pick={setChosen} />
          ) : !way ? (
            <How event={event} pick={setWay} later={given ? undefined : () => add()} />
          ) : way === "point" ? (
            <Point
              event={event}
              open={(url) =>
                openSite(path, { mode: "tag", url, event }, async () => void (event in plan || (await save())))
              }
            />
          ) : way === "app" ? (
            <Apps event={event} go={() => add(undefined, `/w/${ws.id}/sources`)} done={() => add()} />
          ) : way === "developer" ? (
            <Ask event={event} entry={plan[event]} done={() => add()} />
          ) : (
            <RuleForm
              event={event}
              kind={way === "page" ? "page" : way === "gtm" ? "dataLayer" : "element"}
              busy={draft.save.isPending}
              add={(name, rule) => add({ name, rule })}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Choice({
  icon: Icon,
  title,
  text,
  badge,
  onPick,
}: {
  icon?: LucideIcon;
  title: string;
  text?: ReactNode;
  badge?: string | false;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      className="group flex w-full items-center gap-3.5 rounded-lg border bg-card px-4 py-3 text-left transition-[border-color,background-color,scale] duration-150 ease-out outline-none hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.99]"
    >
      {Icon && <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {title}
          {badge && (
            <Badge variant="outline" className="border-flow/40 font-normal text-flow">
              {badge}
            </Badge>
          )}
        </span>
        {text && <span className="block text-sm text-muted-foreground">{text}</span>}
      </span>
      <ChevronRight
        className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5"
        aria-hidden
      />
    </button>
  );
}

function What({ taken, pick }: { taken: string[]; pick: (event: string) => void }) {
  const { ws } = useWorkspace();
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  const common = [
    ...(ws.kind === "leads" ? [] : COMMON.shop),
    ...(ws.kind === "shop"
      ? []
      : [...(ws.buyers === "companies" ? [] : COMMON.people), ...(ws.buyers === "people" ? [] : COMMON.companies)]),
  ].filter((e, i, all) => !taken.includes(e) && all.indexOf(e) === i);
  function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!NAME.test(n) || n === "*") return setProblem("Say what they do, such as Brochure Downloaded.");
    if (taken.includes(n)) return setProblem(`${n} is already on your list.`);
    pick(n);
  }
  return (
    <div className="grid gap-6">
      {common.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {common.slice(0, 8).map((e) => (
            <Choice key={e} title={means(e)!} text={e} onPick={() => pick(e)} />
          ))}
        </div>
      )}
      <form onSubmit={submit}>
        <Field data-invalid={problem ? true : undefined}>
          <FieldLabel htmlFor="what-else">Something else</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="what-else"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Brochure Downloaded"
              aria-invalid={problem ? true : undefined}
            />
            <Button type="submit" variant="outline">
              Next
            </Button>
          </div>
          {problem ? (
            <FieldError>{problem}</FieldError>
          ) : (
            <FieldDescription>
              Name what happened. This is the name you&apos;ll see in your numbers and your tools.
            </FieldDescription>
          )}
        </Field>
      </form>
    </div>
  );
}

function How({ event, pick, later }: { event: string; pick: (w: Way) => void; later?: (() => void) | undefined }) {
  const seen = useEventNames().data?.find((e) => e.name === event);
  const backend = FROM_BACKEND.has(event);
  // For money, what the browser says comes last.
  const ways = backend
    ? [...WAYS].sort(
        (a, b) => Number(b.id === "app" || b.id === "developer") - Number(a.id === "app" || a.id === "developer"),
      )
    : WAYS;
  return (
    <div className="grid gap-4">
      {seen && seen.count > 0 && (
        <p className="rounded-lg bg-flow-soft px-4 py-3">
          It&apos;s already coming in, {count(seen.count)} times in 30 days.{" "}
          {later && "Add it to your list, or catch it another way too."}
        </p>
      )}
      <div className="grid gap-2">
        {ways.map((w) => (
          <Choice
            key={w.id}
            icon={w.icon}
            title={w.title}
            text={w.text}
            badge={backend ? w.id === "app" && "Best for this" : w.id === "point" && "Easiest"}
            onPick={() => pick(w.id)}
          />
        ))}
      </div>
      {backend && (
        <p className="text-sm text-muted-foreground">
          A visitor&apos;s browser can miss this or send it twice, so your shop, CRM or server is the better witness.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="link"
          className="h-auto px-0 font-normal text-muted-foreground"
          onClick={() => pick("hand")}
        >
          I know the CSS selector
        </Button>
        {later && (
          <Button type="button" variant="outline" onClick={later}>
            {seen?.count ? "Add it to my list" : "Decide later"}
          </Button>
        )}
      </div>
    </div>
  );
}

export function SitePage({
  action,
  onOpen,
  hint,
}: {
  action: string;
  onOpen: (url: string) => Promise<unknown>;
  hint: string;
}) {
  const sources = useSources();
  const origins = (sources.data ?? []).filter((s) => s.type === "browser").flatMap((s) => s.origins);
  // The page it was opened for, when a landing page sent them (B331).
  const [params] = useSearchParams();
  const [url, setUrl] = useState<string | undefined>(params.get("page") ?? undefined);
  if (sources.data && !origins.length)
    return (
      <p>
        Connect your website first, under{" "}
        <Link to="../sources" relative="path" className="font-medium underline underline-offset-4">
          Sources
        </Link>
        .
      </p>
    );
  const page = url ?? (origins.length ? `${homeOf(origins)}/` : "");
  return (
    <Field>
      <FieldLabel htmlFor="site-page">Page on your site</FieldLabel>
      <div className="flex flex-wrap gap-2">
        <Input
          id="site-page"
          value={page}
          onFocus={() => setUrl(page)}
          onChange={(e) => setUrl(e.target.value)}
          inputMode="url"
          className="min-w-0 flex-1 basis-64"
        />
        <Button type="button" onClick={() => void onOpen(page)}>
          <MousePointerClick aria-hidden /> {action}
        </Button>
      </div>
      <FieldDescription>{hint}</FieldDescription>
    </Field>
  );
}

function Point({ event, open }: { event: string; open: (url: string) => Promise<boolean> }) {
  const [gone, setGone] = useState(false);
  if (gone)
    return (
      <div role="status" className="grid justify-items-center gap-2 py-8 text-center">
        <MousePointerClick className="size-8 text-flow" aria-hidden />
        <p className="text-lg font-medium">Carry on in the new tab</p>
        <p className="max-w-[44ch] text-muted-foreground">
          Click what means {event} there. It brings you back here to add it.
        </p>
      </div>
    );
  return (
    <div className="grid gap-6">
      <ol className="grid gap-3 sm:grid-cols-3">
        {["Your site opens in a new tab", "Click the button, link or form", "Come back here and add it"].map((s, i) => (
          <li key={s} className="flex items-baseline gap-2.5 rounded-lg bg-secondary px-3.5 py-3 text-sm">
            <span className="font-semibold text-muted-foreground">{i + 1}</span> {s}
          </li>
        ))}
      </ol>
      <SitePage
        action="Open my site"
        hint="Start on the page it happens on. The link works once, for 10 minutes."
        onOpen={async (url) => setGone(await open(url))}
      />
    </div>
  );
}

function Apps({ event, go, done }: { event: string; go: () => void; done: () => void }) {
  const apps = (useSources().data ?? []).filter((s) => s.type === "connector" && !s.cost);
  return (
    <div className="grid gap-5">
      <p>
        {apps.length ? (
          <>
            You have <span className="font-medium">{apps.map((a) => a.name).join(", ")}</span> connected. If {event} is
            something it sends, it shows up here by itself.
          </>
        ) : (
          "Connect the app where this happens, such as Shopify, Stripe, Calendly or Typeform. Its events then come in by themselves."
        )}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant={apps.length ? "outline" : "default"} onClick={go}>
          Connect an app
        </Button>
        {apps.length > 0 && (
          <Button type="button" onClick={done}>
            Add it and wait
          </Button>
        )}
      </div>
    </div>
  );
}

// What each common event is worth sending with, as code.
const CARRIES: [RegExp, string][] = [
  [
    /^Order /,
    '{ order_id: "1001", value: 70, currency: "USD", products: [{ product_id: "mug-1", name: "Mug", price: 35, quantity: 2 }] }',
  ],
  [
    /^(Product (Viewed|Added|Removed)|Product Added)/,
    '{ product_id: "mug-1", name: "Mug", price: 35, currency: "USD" }',
  ],
  [/^Checkout Started/, '{ value: 70, currency: "USD", products: [{ product_id: "mug-1", quantity: 2 }] }'],
];
function Ask({ event, entry, done }: { event: string; entry: PlanEntry | undefined; done: () => void }) {
  const own = Object.keys(entry?.properties?.properties ?? {});
  const carries = own.length
    ? `{ ${own.map((k) => `${k}: ...`).join(", ")} }`
    : CARRIES.find(([re]) => re.test(event))?.[1];
  const args = [JSON.stringify(event), ...(carries ? [carries] : [])].join(", ");
  const message = `Hi! Could you send an event to Olanva ${means(event) ? `when ${means(event)!.toLowerCase()}` : `for "${event}"`}?

The name has to be exactly: ${event}

On the site:
olanva.track(${args});
${FROM_BACKEND.has(event) ? `\nFrom the server is better if you can, as a browser can miss it:\nolanva.track(${JSON.stringify(event)}, ${carries ?? "{}"}, { userId: "user-1" });\n` : ""}
I'll see it in Olanva as soon as the first one arrives. Thank you!`;
  return (
    <div className="grid gap-4">
      <div className="rounded-lg border bg-secondary/60">
        <div className="flex items-center justify-between border-b px-4 py-2">
          <p className="text-sm text-muted-foreground">Message for your developer</p>
          <CopyButton value={message} label="Copy the message" text="Copy" />
        </div>
        <p className="px-4 py-3 text-sm leading-relaxed break-words whitespace-pre-wrap">{message}</p>
      </div>
      <Button type="button" className="justify-self-end" onClick={done}>
        Add it and wait for the first one
      </Button>
    </div>
  );
}
