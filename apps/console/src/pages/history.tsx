import { useState, type FormEvent } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShowMore } from "@/components/show-more";
import { useSearchParams } from "react-router";
import { Download, History as HistoryIcon, RotateCcw, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Reveal } from "@/components/reveal";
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
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { call, get, type Action, type AuditEntry, type Replay, type Version } from "@/lib/api";
import { ago, count, itemLabel, sourceName, when } from "@/lib/format";
import { useItemNames } from "@/lib/item-names";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { lost } from "@/lib/missing";

// What a person did, in words.
const DID: Record<Action, string> = {
  publish: "Published",
  rollback: "Went back to an older version",
  approve: "Approved changes",
  replay: "Sent failed events again",
  "draft.edit": "Made changes, not live yet",
  "costs.add": "Added ad costs",
  "costs.remove": "Removed ad costs",
  "rate.set": "Set an exchange rate",
  "rate.remove": "Removed an exchange rate",
  "summary.set": "Changed the weekly summary",
  "summary.remove": "Stopped the weekly summary",
  "destination.test": "Sent a test",
  "alert.create": "Added an alert",
  "alert.update": "Changed an alert",
  "alert.remove": "Removed an alert",
  "connection.set": "Saved a tool's keys",
  "connection.remove": "Removed a tool's keys",
  "import.run": "Imported a file",
  "member.set": "Changed someone's access",
  "member.remove": "Removed someone",
  "privacy.erase": "Erased a person",
  "privacy.export": "Exported a person's data",
  "privacy.downloaded": "Downloaded an export",
  "privacy.erased": "Erased a person",
  "people.join": "Joined two people into one",
  "people.split": "Took one person apart into two",
  "people.apart": "Said two people aren't the same",
  settings: "Changed the settings",
  "install-link.create": "Shared the setup steps",
  "source.create": "Added a source",
  "source.update": "Changed a source",
  "lead.add": "Added a lead from a chat",
  "source.remove": "Removed a source",
  "source.back": "Put a source back",
  "tagger.open": "Picked on the site",
  "tagger.test": "Tested something caught on the site",
  "warehouse.reload": "Loaded a warehouse again",
  "lead.mark": "Marked a lead",
  "goals.set": "Changed the goals",
  "note.add": "Added a note",
  "note.remove": "Removed a note",
  "share.add": "Made a client link",
  "share.remove": "Stopped a client link",
  "link.add": "Made a short link",
  "link.change": "Changed a short link",
  "link.remove": "Removed a short link",
  "landing.add": "Added a landing page",
  "landing.rename": "Renamed a landing page",
  "landing.remove": "Removed a landing page",
  "test.start": "Started a page test",
  "test.end": "Ended a page test",
  "test.remove": "Removed a page test",
  "setup.use": "Used a setup file",
};
// One an older version wrote reads from its name.
const did = (a: string) => DID[a as Action] ?? a.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());

export function History() {
  const [params, setParams] = useSearchParams();
  return (
    <>
      <PageHeader title="History" lede="What went live, who changed what, and what was sent again." />
      <Tabs
        value={params.get("tab") ?? "versions"}
        onValueChange={(t) => setParams(t === "versions" ? {} : { tab: t })}
      >
        <TabsList>
          <TabsTrigger value="versions">What went live</TabsTrigger>
          <TabsTrigger value="audit">Who did what</TabsTrigger>
          <TabsTrigger value="replays">Sent again</TabsTrigger>
        </TabsList>
        <TabsContent value="versions" className="mt-4">
          <Versions />
        </TabsContent>
        <TabsContent value="audit" className="mt-4">
          <Audit />
        </TabsContent>
        <TabsContent value="replays" className="mt-4">
          <Replays />
        </TabsContent>
      </Tabs>
    </>
  );
}

function Versions() {
  const { path, ws } = useWorkspace();
  const names = useItemNames();
  const q = useQuery({
    queryKey: ["versions", path],
    queryFn: () => get<{ versions: Version[] }>(`${path}/versions`).then((r) => r.versions),
  });
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  const versions = q.data;
  if (versions.length === 0)
    return (
      <Nothing
        icon={<HistoryIcon />}
        title="Nothing published yet"
        text="Each time you publish, what changed is kept here, so you can go back to it."
      />
    );
  const live = versions[0]!.version;
  const changes = (list: Version["changes"]) => (
    <ul className="grid gap-0.5 text-sm">
      {list.map((c) => (
        <li key={c.item}>
          {itemLabel(c.item, names)} <span className="text-muted-foreground">{c.change}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <ol className="divide-y rounded-xl border bg-card" aria-label="Versions">
      {versions.map((v) => (
        <li key={v.version} className="flex items-start gap-4 p-4">
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-sm font-semibold tabular-nums"
            aria-label={`Version ${v.version}`}
          >
            {v.version}
          </span>
          <div className="grid min-w-0 flex-1 gap-1.5">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
              <div className="min-w-0">
                <p className="font-medium">
                  {v.note || (v.kind === "rollback" ? "Went back" : `Version ${v.version}`)}
                  {v.version === live && (
                    <Badge variant="outline" className="ml-2 border-flow/40 align-middle text-flow">
                      Live
                    </Badge>
                  )}
                </p>
                <p className="text-sm text-muted-foreground">
                  {v.kind === "rollback" ? "Taken back" : "Published"} by {v.author},{" "}
                  <span title={when(v.publishedAt)}>{ago(v.publishedAt)}</span>
                </p>
              </div>
              {v.version !== live && can(ws, "edit") && <Rollback version={v.version} />}
            </div>
            {v.changes.length <= 4 ? (
              changes(v.changes)
            ) : (
              <>
                {changes(v.changes.slice(0, 3))}
                <Reveal label={`${v.changes.length - 3} more changes`}>
                  <div className="mt-0.5">{changes(v.changes.slice(3))}</div>
                </Reveal>
              </>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

// B153: no approval needed, and the reason is kept.
function Rollback({ version }: { version: number }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const r = await call<{ version: number }>("POST", `${path}/rollback`, {
        version,
        reason: String(new FormData(e.currentTarget).get("reason") ?? "").trim(),
      });
      toast.success(`Version ${version} is live again, as version ${r.version}`);
      setOpen(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["versions", path] }),
        qc.invalidateQueries({ queryKey: ["draft", path] }),
      ]);
    } catch (err) {
      showError(err);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Go back to this
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Go back to version {version}?</DialogTitle>
            <DialogDescription>
              Everything works as it did then, straight away and with no approval. Changes you haven&apos;t published
              are kept.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            name="reason"
            required
            maxLength={500}
            placeholder="Why? Your team sees this here."
            aria-label="Reason"
          />
          <DialogFooter>
            <Button type="submit">Go back</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const MARKED: Record<string, string> = { new: "New", good: "Good", won: "Won", bad: "Not a fit" };
// What it was done to. A removed thing's own id says nothing.
const target = (e: AuditEntry, names: Record<string, string>) => {
  const t = e.target ?? "";
  if (/^([0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9]{32})$/.test(t) || e.action === "goals.set") return "";
  if (e.action === "lead.mark") return MARKED[t] ?? t;
  return /^(destinations|plan|rules|audiences|rollups|traitQueries)\./.test(t) ? itemLabel(t, names) : sourceName(t);
};

function Audit() {
  const { path, ws } = useWorkspace();
  const names = useItemNames();
  const q = useInfiniteQuery({
    queryKey: ["audit", path],
    queryFn: ({ pageParam }) =>
      get<{ entries: AuditEntry[]; next: string | null }>(`${path}/audit${pageParam ? `?before=${pageParam}` : ""}`),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
  });
  // The same thing done over and over reads as one, with how many times.
  const entries = q.data?.pages
    .flatMap((p) => p.entries)
    .reduce<(AuditEntry & { times: number })[]>((all, e) => {
      const last = all.at(-1);
      if (last && last.actor === e.actor && last.action === e.action && last.target === e.target) last.times += 1;
      else all.push({ ...e, times: 1 });
      return all;
    }, []);
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!entries) return null;
  if (entries.length === 0)
    return <Nothing icon={<ScrollText />} title="Nothing logged yet" text="What each person changes shows here." />;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {can(ws, "manage") && (
        <Button asChild variant="outline" className="justify-self-end">
          <a href={`/api/v1${path}/audit.csv`} download>
            <Download /> Download it all
          </a>
        </Button>
      )}
      <div className="rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">When</TableHead>
              <TableHead>What</TableHead>
              <TableHead>On</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((e) => (
              <TableRow key={e.id}>
                <TableCell className="pl-4" title={when(e.at)}>
                  <div className="whitespace-nowrap">{ago(e.at)}</div>
                  <div className="max-w-52 truncate text-xs text-muted-foreground">{e.actor}</div>
                </TableCell>
                <TableCell>
                  {did(e.action)}
                  {e.times > 1 && <span className="text-muted-foreground">, {e.times} times</span>}
                </TableCell>
                <TableCell className="max-w-60 truncate text-muted-foreground">{target(e, names)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <ShowMore q={q} what="entries" />
      </div>
    </div>
  );
}

const REPORT: Record<string, string> = {
  resent: "sent again",
  alreadySent: "already there",
  noConsent: "held back, with no consent",
  notRouted: "no longer meant for it",
  tooOld: "too old for the tool",
};

function Replays() {
  const { path } = useWorkspace();
  const q = useQuery({
    queryKey: ["replays", path],
    queryFn: () => get<{ replays: Replay[] }>(`${path}/replays`).then((r) => r.replays),
    refetchInterval: 5_000,
  });
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  const rows = q.data;
  if (rows.length === 0)
    return (
      <Nothing
        icon={<RotateCcw />}
        title="Nothing sent again yet"
        text="When a tool misses events, send them again from Health."
      />
    );
  return (
    <ul className="divide-y rounded-xl border bg-card" aria-label="Sent again">
      {rows.map((r) => (
        <li key={r.id} className="p-4">
          <p>
            {r.mode === "dead" ? "What failed" : "A stretch of time"}, to {r.destinations.join(", ")}, by{" "}
            {r.requestedBy} <span className="text-muted-foreground">{ago(r.createdAt)}</span>
          </p>
          <p className="text-sm text-muted-foreground">
            {r.status === "done" && r.report
              ? Object.entries(r.report)
                  .filter(([k, v]) => REPORT[k] && typeof v === "number" && v > 0)
                  .map(([k, v]) => `${v} ${REPORT[k]}`)
                  .join(", ") || "Nothing to send again"
              : r.status === "queued"
                ? "Starting"
                : r.status === "failed"
                  ? `Stopped. ${String(r.report?.["error"] ?? "")}`
                  : `Sending, ${count(Number(r.report?.["resent"] ?? 0))} so far`}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Nothing({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
