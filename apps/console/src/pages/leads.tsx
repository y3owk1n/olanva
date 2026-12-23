import { useState, type FormEvent } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, CircleDollarSign, CircleSlash, Inbox, MessageCircle, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { Confirm } from "@/components/confirm";
import { CurrencyPicker } from "@/components/currency-picker";
import { ANON, Face } from "@/components/face";
import { RangePicker } from "@/components/range-picker";
import { TextField } from "@/components/text-field";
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
import { Field, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { call, get } from "@/lib/api";
import { ago, count, when } from "@/lib/format";
import { asked, money, spanOf, useRange } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";

type Status = "new" | "good" | "bad" | "won";
type Lead = {
  eventId: string;
  at: string;
  person: { id: string; name: string | null; email: string | null; phone: string | null; userId: string | null } | null;
  status: Status;
  crm: boolean;
  value: number | null;
  currency: string | null;
  by: string | null;
  sendAt: string | null;
  told: boolean;
  came: { channel: string; campaign: string | null; site: string | null; page: string | null } | null;
  said: [string, string][];
};
type Answer = {
  codes: boolean;
  counts: Record<Status, number>;
  leads: Lead[];
  more: boolean;
  shown: number;
  currency: string | null;
  days: number;
  from: string;
  to: string;
};

const TABS: [Status | "all", string][] = [
  ["new", "New"],
  ["good", "Good"],
  ["won", "Won"],
  ["bad", "Not a fit"],
  ["all", "All"],
];
const MARKS: { id: Exclude<Status, "new">; label: string; icon: LucideIcon }[] = [
  { id: "good", label: "Good", icon: BadgeCheck },
  { id: "won", label: "Won", icon: CircleDollarSign },
  { id: "bad", label: "Not a fit", icon: CircleSlash },
];
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const words = (k: string) =>
  k
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
const nameOf = (l: Lead) => l.person?.name ?? l.person?.email ?? l.person?.phone ?? l.person?.userId ?? ANON;

// B339: each lead, what brought it, and one tap to say how it turned out.
export function LeadsPage() {
  const { ws, path } = useWorkspace();
  const { days, set } = useRange("30");
  const [tab, setTab] = useState<Status | "all">("new");
  const [skip, setSkip] = useState(0);
  const q = useQuery({
    queryKey: ["leads", path, days, tab, skip],
    queryFn: () =>
      get<Answer>(
        `${path}/leads?${new URLSearchParams({ ...asked(days), tz, skip: String(skip), ...(tab !== "all" && { status: tab }) })}`,
      ),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const r = q.data;
  const all = r ? Object.values(r.counts).reduce((a, b) => a + b, 0) : 0;
  const span = r ? spanOf(r) : "";
  const pick = (t: Status | "all") => (setTab(t), setSkip(0));
  return (
    <>
      <PageHeader
        title="Leads"
        lede="Say how each one turned out. Your ad tools learn to find more like the good ones."
      >
        {r?.codes && can(ws, "edit") && <FromChat />}
        <RangePicker days={days} onChange={(d) => (set({ days: d }), setSkip(0))} />
      </PageHeader>
      {!r ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : !all ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Inbox />
            </EmptyMedia>
            <EmptyTitle>No leads in {span}</EmptyTitle>
            <EmptyDescription>
              One shows up here for each Lead Created. Set up what counts as one under Tracking, such as a form or a
              booking.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <div className="mb-4 max-w-full overflow-x-auto pb-1">
            <Tabs value={tab} onValueChange={(v) => pick(v as typeof tab)}>
              <TabsList aria-label="Which leads">
                {TABS.map(([id, label]) => (
                  <TabsTrigger key={id} value={id}>
                    {label}{" "}
                    <span className="ml-1 text-muted-foreground tabular-nums">
                      {count(id === "all" ? all : r.counts[id])}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
          {r.leads.length === 0 ? (
            <p className="rounded-xl border border-dashed px-5 py-10 text-center text-muted-foreground">
              {tab === "new" ? "You've been through them all." : `None in ${span}.`}
            </p>
          ) : (
            <ul
              aria-label="Leads"
              className={cn(
                "divide-y rounded-xl border bg-card transition-opacity duration-200",
                q.isPlaceholderData && "opacity-60",
              )}
            >
              {r.leads.map((l) => (
                <Row key={l.eventId} l={l} usual={r.currency} />
              ))}
            </ul>
          )}
          {(skip > 0 || r.more) && (
            <div className="mt-4 flex justify-between">
              <Button variant="outline" disabled={!skip} onClick={() => setSkip(Math.max(0, skip - r.shown))}>
                Newer
              </Button>
              <Button variant="outline" disabled={!r.more} onClick={() => setSkip(skip + r.shown)}>
                Older
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}

// B346: someone who wrote, found by the code in their first message.
function FromChat() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      const r = await call<{ had: boolean; followed: boolean }>(
        "POST",
        `${path}/leads/from-chat`,
        Object.fromEntries(["code", "name", "phone", "email"].map((k) => [k, String(f.get(k) ?? "")])),
      );
      setOpen(false);
      const who = String(f.get("name") ?? "").trim() || "The lead";
      toast.success(
        r.had ? `${who} was here already. What you typed is added` : `${who} is added`,
        r.followed
          ? {}
          : { description: "They didn't allow being followed on your site, so what brought them isn't known." },
      );
      // It goes in like any event, which takes a moment.
      for (const ms of [1_500, 5_000]) setTimeout(() => void qc.invalidateQueries({ queryKey: ["leads", path] }), ms);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <MessageCircle aria-hidden /> Add from a chat
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a lead from a chat</DialogTitle>
          <DialogDescription>The code in their first message tells which visit and ad brought them.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <TextField
            label="Code"
            name="code"
            required
            autoFocus
            autoComplete="off"
            placeholder="K7P2Q"
            hint="After Ref, at the end of their message. You can paste the whole message."
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Name" name="name" autoComplete="off" />
            <TextField label="Phone" name="phone" type="tel" autoComplete="off" placeholder="+60 12 345 6789" />
          </div>
          <TextField
            label="Email"
            name="email"
            type="email"
            autoComplete="off"
            hint="A phone or email helps your ad tools match them."
          />
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              Add lead
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Row({ l, usual }: { l: Lead; usual: string | null }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [winning, setWinning] = useState(false);
  const [asking, setAsking] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const name = nameOf(l);
  const also = l.person?.name ? (l.person.email ?? l.person.phone) : l.person?.email ? l.person.phone : null;
  const edit = can(ws, "edit");

  async function mark(status: Status, more: { value?: number; currency?: string } = {}) {
    setBusy(true);
    try {
      await call("POST", `${path}/leads/${encodeURIComponent(l.eventId)}`, { status, ...more });
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["leads", path] }),
        qc.invalidateQueries({ queryKey: ["performance", path] }),
      ]);
      const said = {
        new: `${name} is new again`,
        good: `${name} is a good lead`,
        bad: `${name} isn't a fit`,
        won: `${name} is won`,
      }[status];
      toast.success(said, {
        action: {
          label: "Undo",
          onClick: () =>
            void mark(
              l.crm ? "new" : l.status,
              l.status === "won" && l.value !== null && l.currency ? { value: l.value, currency: l.currency } : {},
            ),
        },
      });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  const go = (status: Status) => (status === "won" ? setWinning(true) : void mark(status));
  // Pressing the one it has takes it off.
  const pick = (v: string) => {
    const status = (v || "new") as Status;
    if (l.told) setAsking(status);
    else go(status);
  };
  const waits = l.sendAt && (l.status === "good" || l.status === "won") && !l.told;

  return (
    <li
      aria-label={name}
      className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-x-4 gap-y-3 px-5 py-4 md:grid-cols-[2.5rem_minmax(0,1.4fr)_minmax(0,1fr)_auto] md:px-6"
    >
      <Face name={name} />
      <div className="min-w-0">
        {l.person ? (
          <Link
            to={`/w/${ws.id}/profiles/${l.person.id}`}
            className="block truncate rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {name}
          </Link>
        ) : (
          <p className="font-medium">{name}</p>
        )}
        <p className="truncate text-sm text-muted-foreground" title={when(l.at)}>
          {[also, ago(l.at)].filter(Boolean).join(", ")}
        </p>
        {l.said.length > 0 && (
          <p className="mt-1.5 line-clamp-2 text-sm">
            {l.said.map(([k, v]) => (
              <span key={k} className="mr-3">
                <span className="text-muted-foreground">{words(k)}</span> {v}
              </span>
            ))}
          </p>
        )}
      </div>
      <div className="col-start-2 min-w-0 md:col-start-3">
        <p className="text-sm text-muted-foreground max-md:sr-only">Came by</p>
        <p className="truncate" title={l.came?.campaign ?? undefined}>
          {l.came?.channel ?? "Not known"}
          {l.came?.campaign && <span className="text-muted-foreground">, {l.came.campaign}</span>}
        </p>
        {l.came?.page && l.came.page !== "/" && <p className="truncate text-sm text-muted-foreground">{l.came.page}</p>}
      </div>
      <div className="col-start-2 min-w-0 md:col-start-4 md:text-right">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={l.status === "new" ? "" : l.status}
          onValueChange={pick}
          disabled={!edit || busy}
          aria-label={`How ${name} turned out`}
        >
          {MARKS.map((m) => (
            <ToggleGroupItem
              key={m.id}
              value={m.id}
              className={cn(
                "gap-1.5 px-2.5 data-[state=on]:text-foreground",
                m.id === "bad" ? "data-[state=on]:bg-secondary" : "data-[state=on]:bg-flow-soft",
              )}
            >
              <m.icon className={cn(l.status === m.id && m.id !== "bad" && "text-flow")} aria-hidden /> {m.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <p className="mt-1.5 text-xs text-muted-foreground empty:hidden">
          {[
            l.status === "won" && l.value !== null && money(l.value, l.currency),
            l.crm ? "From your CRM" : waits ? "Counted and sent in 5 minutes" : l.told && "Counted and sent",
          ]
            .filter(Boolean)
            .join(". ")}
        </p>
      </div>
      <Won
        open={winning}
        onOpenChange={setWinning}
        name={name}
        usual={l.currency ?? usual}
        value={l.status === "won" ? l.value : null}
        save={(more) => mark("won", more)}
      />
      <Confirm
        open={!!asking}
        onOpenChange={(o) => !o && setAsking(undefined)}
        title="This was sent already"
        description={`Olanva counts ${name} as you say now. Your ad tools keep what they were told, and take a new amount as another sale.`}
        action="Change it"
        onConfirm={() => go(asking!)}
      />
    </li>
  );
}

function Won({
  open,
  onOpenChange,
  name,
  usual,
  value,
  save,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  name: string;
  usual: string | null;
  value: number | null;
  save: (more: { value?: number; currency?: string }) => Promise<void>;
}) {
  const [currency, setCurrency] = useState<string>();
  const own = currency ?? usual ?? "USD";
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const amount = Number(new FormData(e.currentTarget).get("value"));
    onOpenChange(false);
    void save(amount > 0 ? { value: amount, currency: own } : {});
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{name} bought</DialogTitle>
          <DialogDescription>
            With an amount, you see what your ads gave back, and ad tools look for buyers worth as much.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid grid-cols-[minmax(0,1fr)_10rem] items-end gap-3">
            <TextField
              label="What it was worth"
              name="value"
              type="number"
              min={0}
              step="any"
              defaultValue={value ?? undefined}
              autoFocus
            />
            <Field>
              <FieldLabel>Currency</FieldLabel>
              <CurrencyPicker value={own} onChange={(c) => c && setCurrency(c)} label="Currency" />
            </Field>
          </div>
          <DialogFooter>
            <Button type="submit">Mark as won</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
