import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bell,
  Building2,
  CalendarClock,
  Coins,
  FileSpreadsheet,
  Fingerprint,
  Layers,
  Link2,
  ListChecks,
  Megaphone,
  Moon,
  PencilLine,
  Plus,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  Sun,
  UserPlus,
  UserRound,
  Users,
  type LucideIcon,
  LayoutTemplate,
  Target,
} from "lucide-react";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useSidebar } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { useEventNames } from "@/components/event-picker";
import { get, type RecentPerson, type Workspace } from "@/lib/api";
import { ago, plural, sourceName } from "@/lib/format";
import { money, PLATFORM } from "@/lib/insights";
import { setLook, useDark } from "@/lib/look";
import { fit, SLIP } from "@/lib/match";
import { Mark, markOf } from "@/components/logo";
import { can, useDraft, useWorkspace } from "@/lib/workspace";
import { SAYS_IT } from "@/lib/missing";
import { useCatalogue } from "@/lib/tools";
import { useSources } from "@/lib/sources";
import { NAV, pagesOf } from "./nav";

// B275. Something to go to or do. to is a place in the workspace, or from the start with a slash.
// words are what else someone might call it. run is done where they are, and goes nowhere.
type Entry = {
  id: string;
  icon: LucideIcon;
  mark?: string | undefined;
  label: string;
  note?: string | undefined;
  words?: string;
  to: string;
  run?: () => void;
};
type Order = {
  eventId: string;
  type: string;
  name: string | null;
  person: string | null;
  value: number | null;
  currency: string | null;
  receivedAt: string;
};

const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const KEYS = mac ? "\u2318K" : "Ctrl K";
const KEPT = 5;

// What was opened from here lately, on this browser. Names of people stay out of it.
type Kept = Pick<Entry, "id">;
const keptAt = (ws: string) => `ol-found-${ws}`;
function lately(ws: string): Kept[] {
  try {
    const v = JSON.parse(localStorage.getItem(keptAt(ws)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is Kept => typeof x?.id === "string").slice(0, KEPT) : [];
  } catch {
    return [];
  }
}
function keep(ws: string, id: string) {
  try {
    localStorage.setItem(keptAt(ws), JSON.stringify([{ id }, ...lately(ws).filter((x) => x.id !== id)].slice(0, KEPT)));
  } catch {
    // A full or closed store only means nothing is remembered.
  }
}

function actions(ws: Workspace): Entry[] {
  if (!can(ws, "edit")) return [];
  const manage = can(ws, "manage");
  return [
    {
      id: "do link",
      icon: Link2,
      label: "Make a campaign link",
      words: "utm tag qr code url share new short",
      to: "links",
    },
    {
      id: "do landing",
      icon: LayoutTemplate,
      label: "Add a landing page",
      words: "lp microsite unbounce page site new",
      to: "landing?do=add",
    },
    {
      id: "do track",
      icon: ListChecks,
      label: "Track something new",
      words: "event conversion button form page add tag",
      to: "tracking?do=track",
    },
    {
      id: "do audience",
      icon: Users,
      label: "Build an audience",
      words: "new segment list retargeting create",
      to: "audiences?do=new",
    },
    {
      id: "do tool",
      icon: Send,
      label: "Add a tool to send to",
      words: "destination connect integration pixel meta google ads ga4 klaviyo new",
      to: "destinations?do=add",
    },
    {
      id: "do cost",
      icon: PencilLine,
      label: "Write down what an ad cost",
      words: "spend budget influencer podcast billboard add",
      to: "spend?do=hand",
    },
    {
      id: "do sales",
      icon: FileSpreadsheet,
      label: "Upload offline sales or refunds",
      words: "import csv spreadsheet store pos till returns",
      to: "offline?do=file",
    },
    {
      id: "do sale",
      icon: ShoppingBag,
      label: "Write down a sale",
      words: "offline phone order add",
      to: "offline?do=hand",
    },
    {
      id: "do alert",
      icon: Bell,
      label: "Get told when something changes or breaks",
      words: "alert notify drop fall sales down wasted spend slack discord email warn add",
      to: "health?do=alert",
    },
    {
      id: "do goals",
      icon: Target,
      label: "Set a goal for the month",
      words: "target budget kpi sales leads cost per lead",
      to: "performance?do=goals",
    },
    {
      id: "do weekly",
      icon: CalendarClock,
      label: "Get the numbers every week",
      words: "report summary schedule email slack discord",
      to: "performance?do=weekly",
    },
    ...Object.keys(PLATFORM)
      .filter((p) => p !== "other")
      .map((p) => ({
        id: `do upload ${p}`,
        icon: Megaphone,
        mark: p,
        label: `Upload ${PLATFORM[p]} ad costs`,
        words: "spend csv file import budget",
        to: `spend?upload=${p}`,
      })),
    {
      id: "do assistant",
      icon: Sparkles,
      label: "Connect an AI assistant",
      words: "claude chatgpt mcp ask questions key",
      to: "settings?tab=assistant",
    },
    {
      id: "do people",
      icon: FileSpreadsheet,
      label: "Import customers from a file",
      words: "csv spreadsheet contacts upload",
      to: "import",
    },
    ...(manage
      ? [
          {
            id: "do source",
            icon: Plus,
            label: "Connect a website or an app",
            words: "source add shopify stripe hubspot salesforce crm site new",
            to: "sources?do=add",
          },
          {
            id: "do member",
            icon: UserPlus,
            label: "Add someone to the team",
            words: "invite member colleague user access",
            to: "settings?tab=people&do=add",
          },
          {
            id: "do currency",
            icon: Coins,
            label: "Change the currency you report in",
            words: "money exchange rate usd eur gbp",
            to: "settings?tab=money",
          },
        ]
      : []),
    ...(ws.role === "owner"
      ? [
          {
            id: "do erase",
            icon: Fingerprint,
            label: "Export or erase a person",
            words: "gdpr privacy delete request data",
            to: "privacy",
          },
        ]
      : []),
  ];
}

// The typed words, once they have stopped changing for a moment.
function useSettled(text: string, ms = 160): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const t = setTimeout(() => setSettled(text), ms);
    return () => clearTimeout(t);
  }, [text, ms]);
  return settled;
}

export function FindButton({ onOpen }: { onOpen: () => void }) {
  const { setOpenMobile } = useSidebar();
  return (
    <button
      type="button"
      onClick={() => {
        setOpenMobile(false);
        onOpen();
      }}
      aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
      className="flex h-9 w-full items-center gap-2.5 rounded-md border bg-card/60 px-2.5 text-sm text-muted-foreground outline-none hover:bg-card hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <Search className="size-4 shrink-0" aria-hidden />
      <span className="flex-1 text-left">Find anything</span>
      <kbd className="rounded border bg-background px-1.5 font-sans text-xs" aria-hidden>
        {KEYS}
      </kbd>
    </button>
  );
}

export function Find({
  open,
  onOpenChange,
  all,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  all: Workspace[];
}) {
  const state = useRef(open);
  state.current = open;
  useEffect(() => {
    let wait: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(mac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return;
      // Something half filled in stays open, and is not left behind by accident.
      if (
        !state.current &&
        document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')
      )
        return;
      e.preventDefault();
      if (e.repeat) return;
      if (state.current) return onOpenChange(false);
      // One on its way out gives the focus back to its button once gone, and would take it from the box.
      const start = Date.now();
      const openUp = () =>
        Date.now() - start < 500 &&
        document.querySelector('[role="dialog"][data-state="closed"], [role="alertdialog"][data-state="closed"]')
          ? void (wait = setTimeout(openUp, 20))
          : onOpenChange(true);
      clearTimeout(wait);
      wait = setTimeout(openUp, 0);
    };
    // Before the page's own keys, as an editor or a list might take it.
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearTimeout(wait);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onOpenChange]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Opened by a key many times a day, so it doesn't move. */}
      <DialogContent
        showCloseButton={false}
        className="top-[12dvh] max-h-[76dvh] translate-y-0 gap-0 overflow-hidden p-0 duration-0 data-[state=closed]:animate-none data-[state=open]:animate-none sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Find anything</DialogTitle>
        <DialogDescription className="sr-only">
          Pages, people, orders, tools and things to do. Arrow keys move, Enter opens.
        </DialogDescription>
        {open && <Menu all={all} close={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function Menu({ all, close }: { all: Workspace[]; close: () => void }) {
  const { ws, path } = useWorkspace();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const typed = text.trim();
  const settled = useSettled(typed);
  const asking = ws.role !== "reports" && settled.length > 1;
  const elsewhere = useRef(false);

  const config = useDraft().data?.config;
  const modules = new Map((useCatalogue().data ?? []).map((m) => [m.name, m.title]));
  const events = useEventNames();
  const sources = useSources();
  const people = useQuery({
    queryKey: ["people", path, "seen", settled],
    queryFn: () =>
      get<{ currency: string | null; people: RecentPerson[] }>(
        `${path}/profiles/recent?${new URLSearchParams({ q: settled })}`,
      ),
    ...SAYS_IT,
    enabled: asking,
    staleTime: 30_000,
    retry: false,
  });
  // An order's number has a digit in it. Only the exact one is found.
  const orders = useQuery({
    queryKey: ["find-order", path, settled],
    queryFn: () =>
      get<{ events: Order[] }>(`${path}/events?${new URLSearchParams({ q: settled, limit: "10" })}`).then(
        (r) => r.events,
      ),
    ...SAYS_IT,
    enabled: asking && /\d/.test(settled) && !settled.includes("@"),
    staleTime: 30_000,
    retry: false,
  });

  const pages: Entry[] = NAV.flatMap((g) =>
    pagesOf(ws, g.items).map((n) => ({
      id: `page ${n.to}`,
      icon: n.icon,
      label: n.label,
      note: g.label,
      words: n.words,
      to: n.to,
    })),
  );
  const things: Entry[] = [
    ...Object.entries(config?.audiences ?? {}).map(([k, a]) => ({
      id: `audience ${k}`,
      icon: Users,
      label: a.name,
      note: "Audience",
      to: "audiences",
    })),
    ...Object.entries(config?.destinations ?? {}).map(([k, d]) => ({
      id: `tool ${k}`,
      icon: Send,
      mark: d.module,
      label: modules.get(d.module) ?? k,
      note: k === d.module ? "Tool you send to" : `Tool you send to, called ${k}`,
      words: k,
      to: `destinations/${k}`,
    })),
    ...(events.data ?? [])
      .filter((e) => e.planned || e.count > 0)
      .map((e) => ({
        id: `event ${e.name}`,
        icon: Activity,
        label: e.name,
        note: e.count ? `Event, ${plural(e.count, "time")} in 30 days` : "Event, none yet",
        to: e.planned ? `tracking/${encodeURIComponent(e.name)}` : `events?${new URLSearchParams({ name: e.name })}`,
      })),
    ...(sources.data ?? [])
      .filter((s) => s.module !== "csv")
      .map((s) => ({
        id: `source ${s.id}`,
        icon: Layers,
        mark: s.module ?? undefined,
        label: sourceName(s.name),
        note: "Source",
        words: (s.origins ?? []).join(" "),
        to: `sources/${s.id}`,
      })),
  ];
  const spaces: Entry[] = all
    .filter((w) => w.id !== ws.id)
    .map((w) => ({
      id: `space ${w.id}`,
      icon: Building2,
      label: w.name,
      note: "Switch workspace",
      words: "workspace switch",
      to: `/w/${w.id}`,
    }));
  const dark = useDark();
  const doing: Entry[] = [
    ...actions(ws),
    {
      id: "do look",
      icon: dark ? Sun : Moon,
      label: dark ? "Switch to light" : "Switch to dark",
      words: "dark light mode night theme appearance",
      to: "",
      run: () => setLook(dark ? "light" : "dark"),
    },
  ];

  // Ranked here and not by the list, as what comes from the server is matched already.
  const scored = [...pages, ...doing, ...things, ...spaces].map((e) => ({ e, score: fit(typed, e.label, e.words) }));
  // A slip is only looked for when nothing fits what was typed as it is.
  const floor = scored.some((x) => x.score > SLIP) ? SLIP : 0;
  const best = (list: Entry[], most: number) =>
    scored
      .filter((x) => x.score > floor && list.includes(x.e))
      .sort((a, b) => b.score - a.score)
      .slice(0, most);
  type Group = { title: string; items: Entry[]; score: number };
  const group = (title: string, found: { e: Entry; score: number }[]): Group => ({
    title,
    items: found.map((x) => x.e),
    score: found[0]?.score ?? 0,
  });
  let groups: Group[];
  if (!typed) {
    const known = new Map([...pages, ...things, ...doing].map((e) => [e.id, e]));
    const recent = lately(ws.id).flatMap((x) => known.get(x.id) ?? []);
    groups = [
      { title: "Opened lately", items: recent, score: 0 },
      { title: "Do", items: doing.slice(0, 6), score: 0 },
      { title: "Go to", items: pages, score: 0 },
    ];
  } else {
    const current = settled === typed;
    const who: Entry[] = (current ? (people.data?.people ?? []) : []).map((p) => {
      const name = p.name ?? p.email ?? p.phone ?? p.userId ?? "";
      return {
        id: `person ${p.id}`,
        icon: UserRound,
        label: name,
        note:
          [p.email !== name && p.email, p.orders > 0 && money(p.spent, people.data!.currency)]
            .filter(Boolean)
            .join(", ") || undefined,
        to: `profiles/${p.id}`,
      };
    });
    const more =
      who.length > 5
        ? [
            {
              id: "people all",
              icon: UserRound,
              label: `Everyone matching ${typed}`,
              to: `profiles?${new URLSearchParams({ q: typed })}`,
            },
          ]
        : [];
    // The site's copy and the server's are one.
    const seen = new Set<string>();
    const bought: Entry[] = (current ? (orders.data ?? []) : [])
      .filter((o) => o.type === "track" && !seen.has(o.eventId) && seen.add(o.eventId))
      .slice(0, 3)
      .map((o) => ({
        id: `order ${o.eventId}`,
        icon: ShoppingBag,
        label: `${typed}, ${o.name}`,
        note: [o.value !== null && money(o.value, o.currency), o.person, ago(o.receivedAt)].filter(Boolean).join(", "),
        to: `events/${o.eventId}`,
      }));
    groups = [
      group("Go to", best(pages, 5)),
      group("Do", best(doing, 4)),
      group("Yours", best(things, 6)),
      group("Workspaces", best(spaces, 4)),
      { title: "Orders", items: bought, score: bought.length ? 1.1 : 0 },
      { title: "People", items: [...who.slice(0, 5), ...more], score: who.length ? 0.6 : 0 },
    ].sort((a, b) => b.score - a.score);
  }
  const shown = groups.filter((g) => g.items.length);
  const waiting = typed.length > 1 && (settled !== typed || people.isFetching || orders.isFetching);
  const failed = settled === typed && asking && (people.isError || orders.isError);

  // The first is always picked, so Enter does what is on top.
  const ids = shown.flatMap((g) => g.items.map((e) => e.id));
  const [at, setAt] = useState<string>();
  const [moved, setMoved] = useState(false);
  const picked = moved && at && ids.includes(at) ? at : (ids[0] ?? "");

  function go(e: Entry) {
    const to = e.to.startsWith("/") ? e.to : `/w/${ws.id}/${e.to}`;
    if (!/^(person|order|people|space) /.test(e.id)) keep(ws.id, e.id);
    if (e.run) {
      close();
      e.run();
      return;
    }
    if (elsewhere.current) window.open(to, "_blank", "noopener");
    else {
      close();
      void navigate(to);
    }
    elsewhere.current = false;
  }

  return (
    <Command
      label="Find anything"
      shouldFilter={false}
      value={picked}
      onValueChange={(v) => {
        setAt(v);
        setMoved(true);
      }}
      onKeyDownCapture={(e) => {
        if (e.key === "Enter") elsewhere.current = e.metaKey || e.ctrlKey;
      }}
      onClickCapture={(e) => (elsewhere.current = e.metaKey || e.ctrlKey)}
      className="bg-card [&_[data-slot=command-input-wrapper]]:h-13 [&_[data-slot=command-input-wrapper]]:px-4"
    >
      <CommandInput
        autoFocus
        value={text}
        onValueChange={(v) => {
          setText(v);
          setMoved(false);
        }}
        placeholder="Find a page, a person, an order, or something to do"
        className="text-base"
      />
      <CommandList className="max-h-[min(58dvh,28rem)] scroll-py-2 p-1.5">
        {shown.map((g) => (
          <CommandGroup key={g.title} heading={g.title}>
            {g.items.map((e) => (
              <Row key={e.id} e={e} onSelect={() => go(e)}>
                {typed ? <Marked text={e.label} typed={typed} /> : e.label}
              </Row>
            ))}
          </CommandGroup>
        ))}
        {!shown.length && (
          <div role="status" className="px-3 py-8 text-center">
            {waiting ? (
              <span className="inline-flex items-center gap-2 text-muted-foreground">
                <Spinner /> Looking
              </span>
            ) : (
              <>
                <p className="font-medium">Nothing called {typed}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Try a page, an email, an order number, or what you want to do.
                </p>
              </>
            )}
          </div>
        )}
        {failed && (
          <p role="status" className="px-3 py-2 text-sm text-caution">
            People and orders couldn&apos;t be searched just now.
          </p>
        )}
      </CommandList>
      <p className="flex items-center gap-4 border-t px-4 py-2 text-xs text-muted-foreground max-sm:hidden" aria-hidden>
        <span>
          <Key>{"\u2191"}</Key> <Key>{"\u2193"}</Key> to move
        </span>
        <span>
          <Key>{"\u21b5"}</Key> to open
        </span>
        <span>
          <Key>{mac ? "\u2318\u21b5" : "Ctrl \u21b5"}</Key> in a new tab
        </span>
        {waiting && shown.length > 0 && <Spinner className="ml-auto size-3.5" />}
      </p>
    </Command>
  );
}

const Key = ({ children }: { children: ReactNode }) => (
  <kbd className="rounded border bg-background px-1 font-sans">{children}</kbd>
);

function Row({ e, onSelect, children }: { e: Entry; onSelect: () => void; children: ReactNode }) {
  return (
    <CommandItem value={e.id} onSelect={onSelect} className="gap-3 px-3 py-2.5">
      {e.mark && markOf(e.mark) ? (
        <Mark name={e.mark} />
      ) : (
        <e.icon className="size-4 text-muted-foreground" aria-hidden />
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {e.note && <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{e.note}</span>}
    </CommandItem>
  );
}

// What was typed stands out where it is found.
function Marked({ text, typed }: { text: string; typed: string }) {
  const at = text.toLowerCase().indexOf(typed.toLowerCase());
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <b className="font-semibold">{text.slice(at, at + typed.length)}</b>
      {text.slice(at + typed.length)}
    </>
  );
}
