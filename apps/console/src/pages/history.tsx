import { useState, type FormEvent } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShowMore } from "@/components/show-more";
import { useSearchParams } from "react-router";
import { History as HistoryIcon, RotateCcw, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Reveal } from "@/components/reveal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { call, get, type AuditEntry, type Replay, type Version } from "@/lib/api";
import { ago, itemLabel, when } from "@/lib/format";
import { useItemNames } from "@/lib/item-names";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";

// What a person did, in words. An action this list does not know reads from its name.
const DID: Record<string, string> = {
  publish: "Published",
  rollback: "Rolled back",
  approve: "Approved changes",
  replay: "Replayed deliveries",
  "draft.edit": "Edited the draft",
  "destination.test": "Sent a test",
  "alert.create": "Added an alert",
  "alert.update": "Changed an alert",
  "alert.remove": "Removed an alert",
  "connection.set": "Saved credentials",
  "connection.remove": "Removed credentials",
  "import.run": "Imported a file",
  "member.set": "Changed someone's access",
  "member.remove": "Removed someone",
  "privacy.erase": "Erased a person",
  "privacy.export": "Exported a person's data",
  "privacy.downloaded": "Downloaded an export",
  "privacy.erased": "Erased a person",
  "source.create": "Added a source",
  "source.update": "Changed a source",
  "tagger.open": "Picked on the site",
  "tagger.test": "Tested a codeless rule",
  "warehouse.reload": "Reloaded a warehouse",
};
const did = (a: string) => DID[a] ?? a.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());

export function History() {
  const [params, setParams] = useSearchParams();
  return (
    <>
      <PageHeader title="History" lede="Every published version, who did what, and replays." />
      <Tabs value={params.get("tab") ?? "versions"} onValueChange={(t) => setParams(t === "versions" ? {} : { tab: t })}>
        <TabsList>
          <TabsTrigger value="versions">Versions</TabsTrigger>
          <TabsTrigger value="audit">Audit log</TabsTrigger>
          <TabsTrigger value="replays">Replays</TabsTrigger>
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
  const q = useQuery({ queryKey: ["versions", path], queryFn: () => get<{ versions: Version[] }>(`${path}/versions`).then((r) => r.versions) });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  const versions = q.data;
  if (versions.length === 0) return <Nothing icon={<HistoryIcon />} title="Nothing published yet" text="The first publish creates version 1." />;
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
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-sm font-semibold tabular-nums" aria-label={`Version ${v.version}`}>
            {v.version}
          </span>
          <div className="grid min-w-0 flex-1 gap-1.5">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
              <div className="min-w-0">
                <p className="font-medium">
                  {v.note || (v.kind === "rollback" ? "Rollback" : `Version ${v.version}`)}
                  {v.version === live && (
                    <Badge variant="outline" className="ml-2 border-flow/40 align-middle text-flow">
                      Live
                    </Badge>
                  )}
                </p>
                <p className="text-sm text-muted-foreground">
                  {v.kind === "rollback" ? "Rolled back" : "Published"} by {v.author}, <span title={when(v.publishedAt)}>{ago(v.publishedAt)}</span>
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
      const r = await call<{ version: number }>("POST", `${path}/rollback`, { version, reason: String(new FormData(e.currentTarget).get("reason") ?? "").trim() });
      toast.success(`Rolled back. Version ${r.version} is live with version ${version}'s config`);
      setOpen(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ["versions", path] }), qc.invalidateQueries({ queryKey: ["draft", path] })]);
    } catch (err) {
      showError(err);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Roll back to this
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Roll back to version {version}</DialogTitle>
            <DialogDescription>This publishes version {version}'s config as a new version, straight away and with no approval. The draft is kept.</DialogDescription>
          </DialogHeader>
          <Textarea name="reason" required maxLength={500} placeholder="Why, for the audit log" aria-label="Reason" />
          <DialogFooter>
            <Button type="submit">Roll back</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Audit() {
  const { path } = useWorkspace();
  const q = useInfiniteQuery({
    queryKey: ["audit", path],
    queryFn: ({ pageParam }) => get<{ entries: AuditEntry[]; next: string | null }>(`${path}/audit${pageParam ? `?before=${pageParam}` : ""}`),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
  });
  const entries = q.data?.pages.flatMap((p) => p.entries);
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!entries) return null;
  if (entries.length === 0) return <Nothing icon={<ScrollText />} title="Nothing logged yet" text="Edits, publishes and sign-ins show here." />;
  return (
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
            <TableCell>{did(e.action)}</TableCell>
            <TableCell className="max-w-60 truncate text-muted-foreground">{e.target}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
    <ShowMore q={q} what="entries" />
    </div>
  );
}

const REPORT: Record<string, string> = { resent: "resent", alreadySent: "already sent", noConsent: "no consent", notRouted: "not routed", tooOld: "too old for the vendor" };

function Replays() {
  const { path } = useWorkspace();
  const q = useQuery({ queryKey: ["replays", path], queryFn: () => get<{ replays: Replay[] }>(`${path}/replays`).then((r) => r.replays), refetchInterval: 5_000 });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  const rows = q.data;
  if (rows.length === 0) return <Nothing icon={<RotateCcw />} title="No replays yet" text="Replay failed deliveries from Health." />;
  return (
    <ul className="divide-y rounded-xl border bg-card" aria-label="Replays">
      {rows.map((r) => (
        <li key={r.id} className="p-4">
          <p>
            {r.mode === "dead" ? "Failed deliveries" : "A time range"} to {r.destinations.join(", ")}, by {r.requestedBy} <span className="text-muted-foreground">{ago(r.createdAt)}</span>
          </p>
          <p className="text-sm text-muted-foreground">
            {r.status === "done" && r.report
              ? Object.entries(r.report)
                  .filter(([k, v]) => REPORT[k] && typeof v === "number" && v > 0)
                  .map(([k, v]) => `${v} ${REPORT[k]}`)
                  .join(", ") || "Nothing to resend"
              : r.status === "queued"
                ? "Waiting for the worker"
                : r.status}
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
