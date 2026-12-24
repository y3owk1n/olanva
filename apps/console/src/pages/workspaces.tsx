import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Building2, ChevronRight, Plus, Search } from "lucide-react";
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
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { TextField } from "@/components/text-field";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { CurrencyPicker } from "@/components/currency-picker";
import { BuyersPicker, KindPicker } from "@/components/kind-picker";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Bare } from "@/app/bare";
import { NameGroup } from "@/components/name-group";
import { useGroups } from "@/lib/groups";
import { toast } from "sonner";
import { PickSetup, saidOf, SetupParts, usualParts } from "@/components/setup";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  ApiFailure,
  call,
  get,
  type Overview,
  type Setup,
  type SetupLeft,
  type SetupPart,
  type Workspace,
} from "@/lib/api";
import { ago, count, plural } from "@/lib/format";
import { useOverview } from "@/lib/overview";
import { ROLE } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { Failed, showError, useMe, useWorkspaces } from "@/lib/workspace";
import { lost } from "@/lib/missing";

type State = { tone: "fault" | "quiet" | "new" | "flow"; says: string; fix?: { label: string; to: string } };

// The first thing wrong with a workspace, else how it is doing.
function stateOf(o: Overview): State {
  const stopped = o.destinations.find((d) => d.enabled && d.stopped);
  if (o.alerts.length)
    return {
      tone: "fault",
      says: o.alerts.length === 1 ? o.alerts[0]! : `${o.alerts.length} alerts are open`,
      fix: { label: "See alerts", to: "health" },
    };
  if (stopped)
    return {
      tone: "fault",
      says: `${stopped.title} has stopped. Its events wait for up to a day`,
      fix: { label: "See what to do", to: `destinations/${stopped.name}` },
    };
  const [worst] = [...o.failed].sort((a, b) => b.count - a.count);
  if (worst)
    return {
      tone: "fault",
      says: `${plural(worst.count, "event")} didn't reach ${worst.title}`,
      fix: { label: "See why", to: "health" },
    };
  if (!o.lastEventAt)
    return { tone: "new", says: "Waiting for its first event", fix: { label: "Finish setup", to: "" } };
  if (o.events === 0)
    return {
      tone: "quiet",
      says: `No events for a day. The last came ${ago(o.lastEventAt)}`,
      fix: { label: "Check its sources", to: "sources" },
    };
  const on = o.destinations.filter((d) => d.enabled).length;
  return {
    tone: "flow",
    says: on ? `Flowing to ${plural(on, "tool")}` : "Events arrive, but go to no tool yet",
    ...(on ? {} : { fix: { label: "Add a tool", to: "destinations" } }),
  };
}
const DOT: Record<State["tone"], string> = {
  fault: "bg-fault",
  quiet: "bg-caution",
  new: "border-2 border-muted-foreground/50",
  flow: "bg-flow",
};
const RANK: Record<State["tone"], number> = { fault: 0, quiet: 1, new: 2, flow: 3 };

function verdict(rows: { w: Workspace; s: State }[]): string {
  const bad = rows.filter((r) => r.s.tone === "fault" || r.s.tone === "quiet");
  if (bad.length === 1) return `${bad[0]!.w.name} needs a look`;
  if (bad.length) return `${bad.length} workspaces need a look`;
  return rows.some((r) => r.s.tone === "flow") ? "Everything is flowing" : "Ready when your events are";
}

// B243: where someone with several workspaces starts.
export function Workspaces() {
  const me = useMe();
  const list = useWorkspaces();
  const overview = useOverview();
  const mine = useGroups();
  const [find, setFind] = useState("");

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  if (!me.data || !list.data) return null;
  if (list.data.length === 1 && !me.data.instanceAdmin) return <Navigate to={`/w/${list.data[0]!.id}`} replace />;
  const admin = me.data.instanceAdmin;

  if (list.data.length === 0)
    return (
      <Bare email={me.data.email} title="Welcome to Olanva">
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Building2 />
            </EmptyMedia>
            <EmptyTitle>{admin ? "Create your first workspace" : "You're not in a workspace yet"}</EmptyTitle>
            <EmptyDescription>
              {admin
                ? "One for each brand or business. It keeps its own events, tools and people."
                : "Ask a workspace owner to add you. It shows up here as soon as they do."}
            </EmptyDescription>
          </EmptyHeader>
          {admin && (
            <EmptyContent>
              <NewWorkspace />
            </EmptyContent>
          )}
        </Empty>
      </Bare>
    );
  if (lost(overview))
    return (
      <Bare email={me.data.email} title="Workspaces">
        <Failed error={overview.error} retry={() => overview.refetch()} />
      </Bare>
    );
  if (!overview.data)
    return (
      <Bare email={me.data.email} title="Workspaces">
        {null}
      </Bare>
    );

  const rows = list.data
    .flatMap((w) => {
      const o = overview.data.find((x) => x.id === w.id);
      return o ? [{ w, o, s: stateOf(o) }] : [];
    })
    .sort((a, b) => RANK[a.s.tone] - RANK[b.s.tone] || b.o.events - a.o.events || a.w.name.localeCompare(b.w.name));
  const groups = new Map<string | null, { id: string | null; name: string | null; rows: typeof rows }>();
  const words = find.trim().toLowerCase();
  // A new group has nothing in it yet, and still has to be found.
  if (!words) for (const g of mine.data?.groups ?? []) groups.set(g.id, { id: g.id, name: g.name, rows: [] });
  for (const r of rows) {
    if (words && !`${r.w.name} ${r.w.group ?? ""}`.toLowerCase().includes(words)) continue;
    const g =
      groups.get(r.w.groupId) ??
      groups.set(r.w.groupId, { id: r.w.groupId, name: r.w.group, rows: [] }).get(r.w.groupId)!;
    g.rows.push(r);
  }
  const sections = [...groups.values()]
    .sort((a, b) => Number(!a.id) - Number(!b.id) || (a.name ?? "").localeCompare(b.name ?? ""))
    .map((g) => (g.id || groups.size === 1 ? g : { ...g, name: "In no group" }));
  const looksAfter = new Set((mine.data?.groups ?? []).map((g) => g.id));
  const events = rows.reduce((n, r) => n + r.o.events, 0);

  return (
    <Bare
      email={me.data.email}
      title={verdict(rows)}
      lede={`${plural(events, "event")} across ${plural(rows.length, "workspace")} in the last day.`}
      action={
        admin && (
          <div className="flex flex-wrap gap-2">
            <NewGroup />
            <NewWorkspace />
          </div>
        )
      }
    >
      {rows.length > 8 && (
        <InputGroup className="mb-6 bg-card sm:max-w-80">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Find a workspace"
            placeholder={`Find one of ${rows.length}`}
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
        </InputGroup>
      )}
      {/* B306: by group, once there are any. Each keeps what needs a look on top. */}
      <div className="grid gap-9">
        {sections.map((g) => (
          <section key={g.id ?? ""} aria-label={g.name ?? "Workspaces"}>
            {g.name && (
              <div className="mb-3 flex items-baseline justify-between gap-4">
                <h2 className="text-lg font-semibold">{g.name}</h2>
                {g.id && looksAfter.has(g.id) && (
                  <Link to={`/groups/${g.id}`} className="text-sm font-medium underline underline-offset-4">
                    People and workspaces
                  </Link>
                )}
              </div>
            )}
            {g.rows.length ? (
              <ul aria-label={g.id ? `Workspaces in ${g.name}` : "Workspaces"} className="grid gap-3">
                {g.rows.map((r) => (
                  <Row key={r.w.id} {...r} />
                ))}
              </ul>
            ) : (
              <p className="rounded-xl border border-dashed px-5 py-6 text-sm text-muted-foreground">
                No workspace you are in. Open the group to put some in.
              </p>
            )}
          </section>
        ))}
        {!sections.length && <p className="text-muted-foreground">No workspace is called that.</p>}
      </div>
    </Bare>
  );
}

// The whole row opens the workspace. Its fix goes straight to the page that has it.
function Row({ w, o, s }: { w: Workspace; o: Overview; s: State }) {
  return (
    <li className="group relative grid items-center gap-x-8 gap-y-4 rounded-xl border bg-card p-5 transition-colors duration-150 hover:border-foreground/30 md:grid-cols-[minmax(0,1fr)_15rem_6rem_1rem]">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Link
            to={`/w/${w.id}`}
            className="truncate rounded-sm text-lg font-semibold outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
          >
            {w.name}
          </Link>
          <span className="text-sm text-muted-foreground">{ROLE[w.role]}</span>
          {o.changes > 0 && <Badge className="bg-draft/10 text-draft">{plural(o.changes, "unpublished change")}</Badge>}
        </div>
        <p className="mt-1.5 flex items-baseline gap-2 text-sm">
          <span className={cn("size-2 shrink-0 rounded-full", DOT[s.tone])} aria-hidden />
          <span className={s.tone === "fault" ? "" : "text-muted-foreground"}>
            {s.says}
            {s.fix && w.role !== "reports" && (
              <>
                {". "}
                <Link
                  to={`/w/${w.id}${s.fix.to ? `/${s.fix.to}` : ""}`}
                  className="relative z-10 font-medium whitespace-nowrap text-foreground underline underline-offset-4"
                >
                  {s.fix.label}
                </Link>
              </>
            )}
          </span>
        </p>
      </div>
      <Link to={`/w/${w.id}`} tabIndex={-1} className="relative z-10">
        <Pulse hours={o.hours} />
      </Link>
      <p className="md:text-right">
        <span className="block font-display text-2xl leading-none font-semibold tabular-nums">{count(o.events)}</span>
        <span className="text-xs text-muted-foreground">last 24 hours</span>
      </p>
      <ChevronRight
        className="size-4 text-muted-foreground transition-transform duration-150 ease-out max-md:hidden [@media(hover:hover)]:group-hover:translate-x-0.5"
        aria-hidden
      />
    </li>
  );
}

// The last 24 hours, one bar an hour, against this workspace's own busiest hour.
function Pulse({ hours }: { hours: number[] }) {
  const top = Math.max(...hours, 1);
  const busiest = hours.indexOf(Math.max(...hours));
  const at = (i: number) => (i === 23 ? "in the last hour" : `${24 - i} hours ago`);
  return (
    <div
      role="img"
      aria-label={
        hours[busiest]
          ? `Events by the hour. Busiest ${at(busiest)}, with ${count(hours[busiest]!)}.`
          : "No events in the last day."
      }
      className="flex h-10 items-end gap-0.5"
    >
      {hours.map((n, i) => (
        <span key={i} title={`${plural(n, "event")} ${at(i)}`} className="flex h-full flex-1 items-end">
          <span
            className={cn("w-full rounded-t-xs", n ? "bg-flow/70 hover:bg-flow" : "bg-border")}
            style={{ height: n ? `${Math.max(10, (n / top) * 100)}%` : "2px" }}
          />
        </span>
      ))}
    </div>
  );
}

function NewGroup() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return (
    <NameGroup
      title="New group"
      action="Make it"
      save={async (name) => {
        try {
          const { group } = await call<{ group: { id: string } }>("POST", "/groups", { name });
          await qc.invalidateQueries({ queryKey: ["groups"] });
          void navigate(`/groups/${group.id}`);
          return true;
        } catch (err) {
          showError(err);
          return false;
        }
      }}
    >
      <Button variant="outline">New group</Button>
    </NameGroup>
  );
}

function NewWorkspace() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<Workspace["kind"]>("shop");
  const [buyers, setBuyers] = useState<Workspace["buyers"]>("people");
  const [currency, setCurrency] = useState<string | null>(null);
  // B292: started from nothing, from another client here, or from a file.
  const list = useWorkspaces();
  const groups = useGroups().data?.groups ?? [];
  const [group, setGroup] = useState("");
  const [from, setFrom] = useState("");
  const [setup, setSetup] = useState<Setup>();
  const [parts, setParts] = useState<SetupPart[]>([]);
  const [wrong, setWrong] = useState("");
  const use = (s: Setup) => (setSetup(s), setParts(usualParts(s)), setKind(s.kind), setBuyers(s.buyers), setWrong(""));
  const asked = useRef("");
  function start(v: string) {
    setFrom(v);
    asked.current = v;
    setSetup(undefined);
    setWrong("");
    if (v && v !== "file")
      get<{ setup: Setup }>(`/w/${v}/setup`).then(
        // The last one picked is the one that counts.
        (x) => asked.current === v && use(x.setup),
        (err: Error) => asked.current === v && setWrong(err.message),
      );
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await call<{ workspace: { id: string }; left: SetupLeft[] }>("POST", "/workspaces", {
        name: new FormData(e.currentTarget).get("name"),
        kind,
        buyers,
        currency,
        ...(group && { group }),
        ...(setup && parts.length && { setup, parts }),
      });
      await qc.invalidateQueries({ queryKey: ["workspaces"] });
      if (setup && parts.length)
        toast.success("The setup is in your draft", {
          description: saidOf(r.left) ?? "Fill in each tool's own account, then publish.",
        });
      void navigate(`/w/${r.workspace.id}`);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <Plus /> New workspace
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <form onSubmit={create} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>New workspace</DialogTitle>
            <DialogDescription>
              One for each brand or business. It keeps its own events, tools and people.
            </DialogDescription>
          </DialogHeader>
          <TextField label="Name" name="name" placeholder="Your brand or company" required maxLength={100} autoFocus />
          {groups.length > 0 && (
            <Field>
              <FieldLabel htmlFor="group">Group</FieldLabel>
              <Select value={group || "none"} onValueChange={(v) => setGroup(v === "none" ? "" : v)}>
                <SelectTrigger id="group" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {group && <FieldDescription>The group&apos;s people are in it from the start.</FieldDescription>}
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="from">Start from</FieldLabel>
            <Select value={from || "nothing"} onValueChange={(v) => start(v === "nothing" ? "" : v)}>
              <SelectTrigger id="from" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="nothing">Nothing</SelectItem>
                {(list.data ?? []).map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
                <SelectItem value="file">A setup file</SelectItem>
              </SelectContent>
            </Select>
            {from && <FieldDescription>Keys, account ids and people never come along.</FieldDescription>}
          </Field>
          {from === "file" && !setup && <PickSetup onPick={use} wrong={setWrong} />}
          {setup && <SetupParts setup={setup} value={parts} onChange={setParts} />}
          {wrong && (
            <p role="alert" className="text-sm text-destructive">
              {wrong}
            </p>
          )}
          <KindPicker kind={kind} onChange={setKind} />
          <BuyersPicker buyers={buyers} onChange={setBuyers} />
          <Field>
            <FieldLabel htmlFor="currency">What do you report in?</FieldLabel>
            <CurrencyPicker id="currency" value={currency} onChange={setCurrency} className="sm:w-full" />
            <FieldDescription>Customers can pay in any currency. Your totals are in this one.</FieldDescription>
          </Field>
          <DialogFooter>
            <Button type="submit" disabled={busy || !currency || (!!from && !setup)}>
              Create workspace
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
