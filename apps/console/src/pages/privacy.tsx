import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/app/shell";
import { call, get, type PrivacyRequest } from "@/lib/api";
import { plural, when } from "@/lib/format";
import { Failed, showError, useWorkspace } from "@/lib/workspace";

const TYPES: [string, string][] = [
  ["email", "Email"],
  ["phone", "Phone, with country code"],
  ["user_id", "User id"],
  ["anonymous_id", "Anonymous id"],
  ["other", "Id in another tool"],
];
const TYPE = /^[a-z][a-z0-9_]{0,39}$/;

// B90, B92, B94: owners and privacy users erase a person or export what is held on them.
export function PrivacyPage() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["privacy", path],
    queryFn: () => get<{ requests: PrivacyRequest[] }>(`${path}/privacy/requests`).then((r) => r.requests),
    // Quick while the worker has one in hand.
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "queued" || r.status === "running") ? 2_000 : 60_000),
  });
  const [type, setType] = useState("email");
  const [other, setOther] = useState("");
  const [value, setValue] = useState("");
  const [confirm, setConfirm] = useState(false);
  const idType = type === "other" ? other.trim() : type;
  const ready = value.trim() !== "" && TYPE.test(idType);

  async function ask(kind: "erase" | "export") {
    try {
      await call("POST", `${path}/privacy/requests`, { kind, type: idType, value: value.trim() });
      toast.success(kind === "erase" ? "Erasure started" : "Export started");
      setValue("");
      setConfirm(false);
      await qc.invalidateQueries({ queryKey: ["privacy", path] });
    } catch (err) {
      showError(err);
    }
  }

  return (
    <>
      <PageHeader title="Privacy" lede="Erase a person everywhere Fluxwren reaches, or export everything held on them. Find them by any one of their identifiers." />
      <form
        className="mb-10 grid max-w-3xl gap-4 sm:grid-cols-[14rem_1fr]"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (ready) void ask("export");
        }}
      >
        <div className="grid gap-2">
          <Label htmlFor="id-type">Find them by</Label>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger id="id-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TYPES.map(([t, label]) => (
                <SelectItem key={t} value={t}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="id-value">{type === "other" ? "Id" : (TYPES.find(([t]) => t === type)?.[1] ?? "Value")}</Label>
          <div className="flex gap-2">
            {type === "other" && <Input aria-label="Id type" placeholder="hubspot_id" value={other} onChange={(e) => setOther(e.target.value)} className="w-40" />}
            <Input id="id-value" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="off" />
          </div>
        </div>
        <div className="flex gap-2 sm:col-start-2">
          <Button type="submit" variant="outline" disabled={!ready}>
            Export their data
          </Button>
          <Button type="button" variant="destructive" disabled={!ready} onClick={() => setConfirm(true)}>
            Erase this person
          </Button>
        </div>
      </form>

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Erase {value.trim()}?</DialogTitle>
            <DialogDescription>
              Their profile, events and deliveries are deleted, their raw log lines become unreadable, and each destination that offers deletion is asked to delete them. Anything later that carries one of their identifiers is dropped. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>
              Keep them
            </Button>
            <Button variant="destructive" onClick={() => void ask("erase")}>
              Erase
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <h2 className="mb-3 text-lg font-semibold">Requests</h2>
      {list.error ? (
        <Failed error={list.error} retry={() => void list.refetch()} />
      ) : list.data?.length === 0 ? (
        <p className="text-muted-foreground">No requests yet. Requests stay listed here without the identifier they were made with.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Asked</TableHead>
              <TableHead>Request</TableHead>
              <TableHead>Outcome</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((r) => (
              <TableRow key={r.id} className="align-top">
                <TableCell className="whitespace-nowrap">
                  {when(r.createdAt)}
                  <div className="text-sm text-muted-foreground">{r.actor}</div>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {r.kind === "erase" ? "Erase" : "Export"} by {r.type.replace("_", " ")}
                </TableCell>
                <TableCell>
                  <Outcome r={r} path={path} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}

const STATUS: Record<string, string> = { confirmed: "deleted", requested: "deletion requested, waiting for the vendor", failed: "failed", "not offered": "the vendor offers no deletion" };

function Outcome({ r, path }: { r: PrivacyRequest; path: string }) {
  const qc = useQueryClient();
  if (r.status === "queued" || r.status === "running") return <span className="text-muted-foreground">Running</span>;
  if (r.status === "failed") return <span role="alert">Failed: {r.report?.error}</span>;
  if (r.kind === "export") {
    const download = async () => {
      try {
        const file = await call<unknown>("GET", `${path}/privacy/requests/${r.id}/file`);
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
        a.download = `export-${r.id}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        await qc.invalidateQueries({ queryKey: ["privacy", path] });
      } catch (err) {
        showError(err);
      }
    };
    return (
      <div className="grid gap-1">
        <span>
          {plural(r.report?.events ?? 0, "event")}, {plural(r.report?.sends ?? 0, "send")}
        </span>
        {r.file ? (
          <Button size="sm" variant="outline" className="w-fit" onClick={() => void download()}>
            Download, once
          </Button>
        ) : (
          <span className="text-sm text-muted-foreground">Downloaded. Ask again for a new copy.</span>
        )}
      </div>
    );
  }
  const rep = r.report;
  return (
    <div className="grid gap-1">
      <span>{rep?.profile ? `Profile erased, ${plural(rep.identifiers ?? 0, "identifier")} suppressed` : `No profile found, ${plural(rep?.identifiers ?? 0, "identifier")} suppressed`}</span>
      <ul className="text-sm">
        {rep?.destinations?.map((d) => (
          <li key={d.destination}>
            <span className="font-medium">{d.destination}</span> ({d.title}): {STATUS[d.status] ?? d.status}
            {d.message && d.status !== "confirmed" ? `. ${d.message}` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
