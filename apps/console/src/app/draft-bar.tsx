import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { call, get, type Change, type Draft } from "@/lib/api";
import { itemLabel, plural } from "@/lib/format";
import { can, showError, useDraft, useWorkspace } from "@/lib/workspace";

// Every leaf of a config item, by its dotted path.
function leaves(v: unknown, at = "", out = new Map<string, string>()): Map<string, string> {
  if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length) for (const [k, x] of Object.entries(v)) leaves(x, at ? `${at}.${k}` : k, out);
  else if (at) out.set(at, JSON.stringify(v));
  return out;
}

// What an approver reviews: each field the change touches, as published and as drafted.
function Fields({ c }: { c: Change }) {
  const was = leaves(c.before);
  const now = leaves(c.after);
  const paths = [...new Set([...was.keys(), ...now.keys()])].sort().filter((p) => was.get(p) !== now.get(p));
  if (paths.length === 0) return null;
  return (
    <dl className="mt-1.5 grid gap-1 font-mono text-xs">
      {paths.map((p) => (
        <div key={p} className="flex flex-wrap gap-x-3">
          <dt className="opacity-75">{p}</dt>
          <dd className="flex flex-wrap gap-x-3">
            {was.has(p) && <del className="opacity-70">{was.get(p)}</del>}
            {now.has(p) ? <ins className="font-semibold no-underline">{now.get(p)}</ins> : <span className="opacity-70">removed</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const needsApproval = (d: Draft, c: Change) => d.approvals === "all" || (d.approvals === "protected" && c.protected);

// Always visible while the shared draft has changes (prd/architecture.md, Console).
export function DraftBar() {
  const { ws, path, me } = useWorkspace();
  const draft = useDraft();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const d = draft.data;
  const touchesDestinations = !!d?.changes.some((c) => c.item.startsWith("destinations."));
  const preview = useQuery({ queryKey: ["preview", path, d?.revision], queryFn: () => get<Preview>(`${path}/preview`), enabled: touchesDestinations });
  if (!d || d.changes.length === 0) return null;

  const chosen = (x: typeof d) => x.changes.filter((c) => !left.has(c.item));
  const picked = chosen(d);
  // B136: payloads the draft would send that fail the vendor's checks.
  const issues = (preview.data?.destinations ?? []).filter((p) => picked.some((c) => c.item === `destinations.${p.name}`)).reduce((n, p) => n + p.issues, 0);
  const waiting = picked.filter((c) => needsApproval(d, c) && c.approvedBy.length === 0);
  const mayApprove = ws.approver && can(ws, "edit");
  const toApprove = picked.filter((c) => needsApproval(d, c) && !c.editedBy.includes(me.email) && !c.approvedBy.includes(me.email));

  async function run<T>(fn: () => Promise<T>, done: (r: T) => void) {
    setBusy(true);
    try {
      done(await fn());
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["draft", path] });
    }
  }

  const publish = () => {
    if (issues > 0 && !confirming) return setConfirming(true);
    setConfirming(false);
    return run(
      () => call<{ version: number }>("POST", `${path}/publish`, { items: picked.map((c) => c.item), ...(note.trim() ? { note: note.trim() } : {}) }),
      (r) => {
        toast.success(`Published version ${r.version}`);
        setOpen(false);
        setNote("");
        setLeft(new Set());
        qc.invalidateQueries({ queryKey: ["versions", path] });
        qc.invalidateQueries({ queryKey: ["checklist", path] });
      },
    );
  };
  const approve = () =>
    run(
      () => call("POST", `${path}/approvals`, { items: Object.fromEntries(toApprove.map((c) => [c.item, c.hash])) }),
      () => toast.success(`Approved ${plural(toApprove.length, "change")}`),
    );
  const rebase = () =>
    run(
      () => call<{ conflicts: string[] }>("POST", `${path}/draft/rebase`),
      (r) =>
        r.conflicts.length
          ? toast.warning("Rebased. Your version won where both changed", { description: r.conflicts.map(itemLabel).join(", ") })
          : toast.success("Rebased onto the published version"),
    );

  return (
    <section aria-label="Unpublished changes" className="sticky bottom-0 z-20 bg-draft text-draft-foreground shadow-[0_-1px_0_var(--draft)]">
      {open && (
        <div className="max-h-[55dvh] overflow-y-auto border-b border-white/15 px-6 py-5 md:px-10">
          {d.rebaseNeeded && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md bg-white/10 px-4 py-3">
              <p>
                Version {d.published} was published after this draft started from version {d.baseVersion}. Rebase the draft onto it before publishing.
              </p>
              <Button variant="secondary" size="sm" disabled={busy || !can(ws, "edit")} onClick={rebase}>
                Rebase draft
              </Button>
            </div>
          )}
          <ul className="grid gap-2">
            {d.changes.map((c) => (
              <li key={c.item} className="flex flex-wrap items-start gap-3">
                <Checkbox
                  id={`pick-${c.item}`}
                  checked={!left.has(c.item)}
                  onCheckedChange={(on) => setLeft((s) => {
                    const n = new Set(s);
                    if (on) n.delete(c.item);
                    else n.add(c.item);
                    return n;
                  })}
                  className="mt-1 border-draft-foreground/60 data-[state=checked]:bg-draft-foreground data-[state=checked]:text-draft"
                  aria-label={`Publish ${itemLabel(c.item)}`}
                />
                <label htmlFor={`pick-${c.item}`} className="min-w-0 flex-1">
                  <span className="font-medium">{itemLabel(c.item)}</span> <span className="opacity-80">{c.change}</span>
                  <span className="block text-sm opacity-75">
                    Changed by {c.editedBy.join(", ") || "someone"}
                    {needsApproval(d, c) && (c.approvedBy.length ? `. Approved by ${c.approvedBy.join(", ")}` : ". Waiting for approval")}
                  </span>
                </label>
                <div className="basis-full pl-7">
                  <Fields c={c} />
                </div>
              </li>
            ))}
          </ul>
          {d.warnings.length > 0 && (
            <ul aria-label="Before you publish" className="mt-6 grid gap-2">
              {d.warnings.map((w) => (
                <li key={w.item} className="text-sm">
                  <span className="font-medium">{itemLabel(w.item)}.</span> {w.message}
                </li>
              ))}
            </ul>
          )}
          {preview.data && preview.data.destinations.length > 0 && <PreviewList p={preview.data} />}
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="Note for the version history (optional)"
            aria-label="Publish note"
            className="mt-5 border-white/25 bg-white/10 text-draft-foreground placeholder:text-draft-foreground/60"
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 px-6 py-3 md:px-10">
        <p className="mr-auto">
          <span className="font-semibold">{plural(d.changes.length, "unpublished change")}</span>
          <span className="opacity-80">
            {confirming
              ? `. ${plural(issues, "payload")} in the preview would fail the vendor's checks and not be sent. Publish anyway?`
              : d.rebaseNeeded
                ? ". Needs a rebase"
                : waiting.length
                  ? `. ${plural(waiting.length, "change")} waiting for approval`
                  : ". Nothing goes live until you publish"}
          </span>
        </p>
        <Button variant="ghost" className="text-draft-foreground hover:bg-white/10 hover:text-draft-foreground" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide changes" : "Review changes"}
        </Button>
        {mayApprove && toApprove.length > 0 && (
          <Button variant="secondary" disabled={busy} onClick={approve}>
            Approve {plural(toApprove.length, "change")}
          </Button>
        )}
        {can(ws, "edit") && (
          <Button className="bg-draft-foreground text-draft hover:bg-draft-foreground/90" disabled={busy || picked.length === 0 || d.rebaseNeeded || waiting.length > 0} onClick={publish}>
            {confirming ? `Publish with ${plural(issues, "issue")}` : picked.length === d.changes.length ? "Publish" : `Publish ${picked.length} of ${d.changes.length}`}
          </Button>
        )}
      </div>
    </section>
  );
}

type Side = { skip: string } | { payload: unknown; issues: { field: string; message: string }[] } | null;
type Preview = { destinations: { name: string; module: string; issues: number; events: { eventId: string; event: string; published: Side; draft: Side }[] }[] };

const shown = (s: Side) => (s === null ? "Not sent" : "skip" in s ? `Skipped: ${s.skip}` : JSON.stringify(s.payload, null, 2));

// B126: what each changed destination would get for its recent events, before and after.
function PreviewList({ p }: { p: Preview }) {
  return (
    <section aria-label="Preview" className="mt-6 grid gap-4">
      <h3 className="font-semibold">Preview against recent events. Nothing is sent</h3>
      {p.destinations.map((d) => (
        <details key={d.name} className="rounded-md bg-white/10 px-4 py-3">
          <summary className="cursor-pointer">
            <span className="font-medium">{d.name}</span> <span className="opacity-80">{plural(d.events.length, "recent event")}</span>
            {d.issues > 0 && <span className="ml-2 font-medium">{plural(d.issues, "issue")}</span>}
          </summary>
          <ul className="mt-3 grid gap-4">
            {d.events.slice(0, 5).map((e) => (
              <li key={e.eventId}>
                <p className="mb-1 text-sm opacity-80">{e.event}</p>
                {e.draft && "issues" in e.draft && e.draft.issues.length > 0 && (
                  <ul className="mb-1 text-sm font-medium">
                    {e.draft.issues.map((i) => (
                      <li key={i.field}>
                        {i.field}: {i.message}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="grid gap-2 md:grid-cols-2">
                  <pre className="overflow-x-auto rounded bg-black/20 p-2 text-xs" aria-label={`Published payload for ${e.event}`}>{shown(e.published)}</pre>
                  <pre className="overflow-x-auto rounded bg-black/20 p-2 text-xs" aria-label={`Draft payload for ${e.event}`}>{shown(e.draft)}</pre>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}
