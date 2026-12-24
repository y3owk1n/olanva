import { useState, type FormEvent } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ShowMore } from "@/components/show-more";
import { toast } from "sonner";
import { Download, Fingerprint, Trash2 } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/app/shell";
import { call, get, type PrivacyRequest } from "@/lib/api";
import { plural, when } from "@/lib/format";
import { Failed, showError, useWorkspace } from "@/lib/workspace";
import { lost } from "@/lib/missing";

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
  const pages = useInfiniteQuery({
    queryKey: ["privacy", path],
    queryFn: ({ pageParam }) =>
      get<{ requests: PrivacyRequest[]; next: string | null }>(
        `${path}/privacy/requests${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    // Quick while the worker has one in hand.
    refetchInterval: (q) =>
      q.state.data?.pages.some((p) => p.requests.some((r) => r.status === "queued" || r.status === "running"))
        ? 2_000
        : 60_000,
  });
  const list = { data: pages.data?.pages.flatMap((p) => p.requests), error: pages.error, refetch: pages.refetch };
  const [type, setType] = useState("email");
  const [other, setOther] = useState("");
  const [value, setValue] = useState("");
  const idType = type === "other" ? other.trim() : type;
  const ready = value.trim() !== "" && TYPE.test(idType);

  async function ask(kind: "erase" | "export") {
    try {
      await call("POST", `${path}/privacy/requests`, { kind, type: idType, value: value.trim() });
      toast.success(kind === "erase" ? "Erasure started" : "Export started");
      setValue("");
      await qc.invalidateQueries({ queryKey: ["privacy", path] });
    } catch (err) {
      showError(err);
    }
  }

  return (
    <>
      <PageHeader
        title="Privacy"
        lede="Export or erase everything held on a person, found by any one of their identifiers."
      />
      <form
        aria-label="Find a person"
        className="mb-10 grid max-w-3xl gap-4 rounded-xl border bg-card p-5"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (ready) void ask("export");
        }}
      >
        <div className="grid gap-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
          <Field>
            <FieldLabel htmlFor="id-type">Find them by</FieldLabel>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger id="id-type" className="w-full">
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
          </Field>
          <Field>
            <FieldLabel htmlFor="id-value">
              {type === "other" ? "Id" : (TYPES.find(([t]) => t === type)?.[1] ?? "Value")}
            </FieldLabel>
            <div className="flex gap-2">
              {type === "other" && (
                <Input
                  aria-label="Id type"
                  placeholder="hubspot_id"
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  className="w-36 shrink-0"
                />
              )}
              <Input
                id="id-value"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                autoComplete="off"
                className="min-w-0"
              />
            </div>
          </Field>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="submit" variant="outline" disabled={!ready}>
            <Download aria-hidden />
            Export their data
          </Button>
          <Confirm
            title={`Erase ${value.trim()}?`}
            description="Their profile, events and deliveries are deleted, and each destination that offers deletion is asked to delete them. Anything later carrying one of their identifiers is dropped. This cannot be undone."
            action="Erase"
            onConfirm={() => void ask("erase")}
          >
            <Button type="button" variant="destructive" disabled={!ready}>
              <Trash2 aria-hidden />
              Erase this person
            </Button>
          </Confirm>
        </div>
      </form>

      <h2 className="text-lg font-semibold">Requests</h2>
      <p className="mt-0.5 mb-4 text-sm text-muted-foreground">Kept without the identifier they were made with.</p>
      {lost(list) ? (
        <Failed error={list.error} retry={() => void list.refetch()} />
      ) : list.data?.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Fingerprint />
            </EmptyMedia>
            <EmptyTitle>No requests yet.</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Asked</TableHead>
                <TableHead>Request</TableHead>
                <TableHead>Outcome</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data?.map((r) => (
                <TableRow key={r.id} className="align-top">
                  <TableCell className="whitespace-nowrap pl-4">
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
          <ShowMore q={pages} what="requests" />
        </div>
      )}
    </>
  );
}

const STATUS: Record<string, string> = {
  confirmed: "deleted",
  requested: "deletion requested, waiting for the vendor",
  failed: "failed",
  "not offered": "the vendor offers no deletion",
};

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
      <span>
        {rep?.profile
          ? `Profile erased, ${plural(rep.identifiers ?? 0, "identifier")} suppressed`
          : `No profile found, ${plural(rep?.identifiers ?? 0, "identifier")} suppressed`}
      </span>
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
