import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { call, get, type AuditEntry, type Replay, type Version } from "@/lib/api";
import { ago, itemLabel, when } from "@/lib/format";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";

export function History() {
  return (
    <>
      <PageHeader title="History" lede="Every published version, who did what, and replays." />
      <Tabs defaultValue="versions">
        <TabsList>
          <TabsTrigger value="versions">Versions</TabsTrigger>
          <TabsTrigger value="audit">Audit log</TabsTrigger>
          <TabsTrigger value="replays">Replays</TabsTrigger>
        </TabsList>
        <TabsContent value="versions" className="mt-6">
          <Versions />
        </TabsContent>
        <TabsContent value="audit" className="mt-6">
          <Audit />
        </TabsContent>
        <TabsContent value="replays" className="mt-6">
          <Replays />
        </TabsContent>
      </Tabs>
    </>
  );
}

function Versions() {
  const { path, ws } = useWorkspace();
  const q = useQuery({ queryKey: ["versions", path], queryFn: () => get<{ versions: Version[] }>(`${path}/versions`).then((r) => r.versions) });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  const versions = q.data;
  if (versions.length === 0) return <p className="text-muted-foreground">Nothing published yet. The first publish creates version 1.</p>;
  const live = versions[0]!.version;
  return (
    <ol className="divide-y border-y">
      {versions.map((v) => (
        <li key={v.version} className="flex flex-wrap items-start gap-x-6 gap-y-2 py-4">
          <span className="w-14 text-2xl font-semibold tabular-nums">{v.version}</span>
          <div className="min-w-0 flex-1">
            <p>
              {v.kind === "rollback" ? "Rolled back" : "Published"} by {v.author} <span className="text-muted-foreground" title={when(v.publishedAt)}>{ago(v.publishedAt)}</span>
              {v.version === live && <span className="ml-2 text-sm font-medium text-flow">Live</span>}
            </p>
            {v.note && <p className="mt-1 text-muted-foreground">{v.note}</p>}
            <ul className="mt-1.5 text-sm">
              {v.changes.map((c) => (
                <li key={c.item}>
                  {itemLabel(c.item)} <span className="text-muted-foreground">{c.change}</span>
                </li>
              ))}
            </ul>
          </div>
          {v.version !== live && can(ws, "edit") && <Rollback version={v.version} />}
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
  const q = useQuery({ queryKey: ["audit", path], queryFn: () => get<{ entries: AuditEntry[] }>(`${path}/audit`).then((r) => r.entries) });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>When</TableHead>
          <TableHead>Who</TableHead>
          <TableHead>What</TableHead>
          <TableHead>On</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {(q.data ?? []).map((e) => (
          <TableRow key={e.id}>
            <TableCell className="whitespace-nowrap text-muted-foreground" title={when(e.at)}>
              {ago(e.at)}
            </TableCell>
            <TableCell>{e.actor}</TableCell>
            <TableCell className="font-mono text-[13px]">{e.action}</TableCell>
            <TableCell className="max-w-80 truncate">{e.target}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const REPORT: Record<string, string> = { resent: "resent", alreadySent: "already sent", noConsent: "no consent", notRouted: "not routed", tooOld: "too old for the vendor" };

function Replays() {
  const { path } = useWorkspace();
  const q = useQuery({ queryKey: ["replays", path], queryFn: () => get<{ replays: Replay[] }>(`${path}/replays`).then((r) => r.replays), refetchInterval: 5_000 });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  const rows = q.data;
  if (rows.length === 0) return <p className="text-muted-foreground">No replays yet. Replay dead deliveries from Health, or a time range with fluxwren replay.</p>;
  return (
    <ul className="divide-y border-y">
      {rows.map((r) => (
        <li key={r.id} className="py-4">
          <p>
            {r.mode === "dead" ? "Dead deliveries" : "A time range"} to {r.destinations.join(", ")}, by {r.requestedBy} <span className="text-muted-foreground">{ago(r.createdAt)}</span>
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
