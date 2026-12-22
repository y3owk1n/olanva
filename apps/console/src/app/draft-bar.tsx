import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { AlertTriangle, ChevronDown, ChevronUp, GitBranch, Undo2 } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { call, get, type Change, type Draft, type Module } from "@/lib/api";
import { itemLabel, plural } from "@/lib/format";
import { useItemNames } from "@/lib/item-names";
import { cn } from "@/lib/utils";
import { can, showError, useDraft, useWorkspace } from "@/lib/workspace";
import { useCatalogue } from "@/pages/destinations";

// Every leaf of a config item, by its dotted path.
function leaves(v: unknown, at = "", out = new Map<string, unknown>()): Map<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length) for (const [k, x] of Object.entries(v)) leaves(x, at ? `${at}.${k}` : k, out);
  else if (at) out.set(at, v);
  return out;
}

const TOP: Record<string, string> = { enabled: "Sending", module: "Tool", connection: "Saved credentials", purposes: "Consent purposes", name: "Name" };
const words = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase());

// A field as the marketer sees it on its own screen: a setting's title, not its key.
function fieldLabel(path: string, module: Module | undefined): string {
  const [head, ...rest] = path.split(".");
  if (!rest.length) return TOP[head!] ?? words(head!);
  if ((head === "settings" || head === "secrets") && rest.length === 1) return module?.settings.properties?.[rest[0]!]?.title ?? words(rest[0]!);
  if (head === "events") return `${rest[0] === "*" ? "Every other event" : rest[0]}: ${rest.slice(1).map(words).join(" ").toLowerCase() || "sent"}`;
  return [head!, ...rest].map(words).join(" › ");
}

function shownValue(v: unknown): string {
  if (v === true) return "On";
  if (v === false) return "Off";
  if (v === null || v === undefined) return "none";
  if (Array.isArray(v)) return v.length ? v.map(shownValue).join(", ") : "none";
  if (typeof v === "object") return Object.keys(v).length ? JSON.stringify(v) : "none";
  return String(v);
}

// What an approver reviews: each field the change touches, as published and as drafted.
function Fields({ c, module }: { c: Change; module: Module | undefined }) {
  const was = leaves(c.before);
  const now = leaves(c.after);
  const same = (p: string) => JSON.stringify(was.get(p)) === JSON.stringify(now.get(p));
  const paths = [...new Set([...was.keys(), ...now.keys()])].sort().filter((p) => !same(p));
  if (paths.length === 0) return null;
  const show = (p: string, v: unknown) => (p === "module" && module ? module.title : shownValue(v));
  return (
    <dl className="mt-2 grid gap-x-6 gap-y-1.5 rounded-md bg-muted/60 px-3 py-2.5 text-sm sm:grid-cols-[minmax(8rem,auto)_1fr]">
      {paths.map((p) => (
        <div key={p} className="contents">
          <dt className="text-muted-foreground">{fieldLabel(p, module)}</dt>
          <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            {was.has(p) && <del className="break-all text-muted-foreground">{show(p, was.get(p))}</del>}
            {was.has(p) && now.has(p) && <span aria-hidden className="text-muted-foreground">to</span>}
            {now.has(p) ? <ins className="font-medium break-all no-underline">{show(p, now.get(p))}</ins> : <span className="text-muted-foreground">removed</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const CHANGE: Record<Change["change"], string> = { added: "Added", changed: "Changed", removed: "Removed" };

const needsApproval = (d: Draft, c: Change) => d.approvals === "all" || (d.approvals === "protected" && c.protected);

// Always visible while the shared draft has changes (prd/architecture.md, Console).
// Publishing ends on a short "Published" note, and lights the routes it changed on the map.
export function DraftBar() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const [live, setLive] = useState<{ version: number; at: number }>();
  useEffect(() => {
    if (!live) return;
    const t = setTimeout(() => setLive(undefined), 2800);
    return () => clearTimeout(t);
  }, [live]);
  const published = (version: number, items: string[]) => {
    const at = Date.now();
    setLive({ version, at });
    qc.setQueryData(["published", path], { items, at });
  };
  return (
    <div className="pointer-events-none sticky bottom-0 z-20 grid gap-2 px-3 pb-3 md:px-8 md:pb-5 *:pointer-events-auto">
      {live && <Published key={live.at} version={live.version} />}
      <Bar onPublished={published} />
    </div>
  );
}

function Published({ version }: { version: number }) {
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLeaving(true), 2400);
    return () => clearTimeout(t);
  }, []);
  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-3 rounded-xl bg-flow px-4 py-3 text-sm text-white shadow-[0_12px_32px_-12px_rgb(19_121_91/0.55)] duration-300",
        leaving ? "animate-out fade-out slide-out-to-bottom-3 [animation-fill-mode:forwards]" : "animate-in fade-in slide-in-from-bottom-3",
      )}
    >
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-white/20">
        <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 12.5l4.5 4.5L19 7" pathLength={1} strokeDasharray="1" className="animate-draw" />
        </svg>
      </span>
      <p>
        <span className="font-semibold">Published.</span> Version {version} is live.
      </p>
    </div>
  );
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function Bar({ onPublished }: { onPublished: (version: number, items: string[]) => void }) {
  const { ws, path, me } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const called = useItemNames();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const d = draft.data;
  // A save shows up here: the bar lifts and the count pops. Not on first load or a workspace switch.
  const bar = useRef<HTMLElement>(null);
  const placed = useRef<DOMRect>(undefined);
  const [, resized] = useState(0);
  useEffect(() => {
    if (!open) return;
    const r = () => resized((n) => n + 1);
    addEventListener("resize", r);
    return () => removeEventListener("resize", r);
  }, [open]);
  const seen = useRef<{ path: string; revision: number }>(undefined);
  const [bumped, setBumped] = useState<number>();
  useEffect(() => {
    if (!d) return;
    const prev = seen.current;
    seen.current = { path, revision: d.revision };
    if (!prev || prev.path !== path || d.revision <= prev.revision) return;
    setBumped(d.revision);
    if (!reduced()) bar.current?.animate([{ transform: "none" }, { transform: "translateY(-4px)", offset: 0.3 }, { transform: "none" }], { duration: 420, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
  }, [path, d]);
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
        onPublished(r.version, picked.map((c) => c.item));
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
  // B223: back to how the live version has it.
  const discard = (items?: Change[]) =>
    run(
      () => call("POST", `${path}/draft/discard`, { revision: d.revision, ...(items && { items: items.map((c) => c.item) }) }),
      () => {
        toast.success(items ? `Discarded ${title(items[0]!)}` : "Discarded every unpublished change");
        setLeft(new Set());
        if (!items) setOpen(false);
        qc.invalidateQueries({ queryKey: ["preview", path] });
      },
    );
  const rebase = () =>
    run(
      () => call<{ conflicts: string[] }>("POST", `${path}/draft/rebase`),
      (r) =>
        r.conflicts.length
          ? toast.warning("Your draft now has the live version. Your edits were kept where both changed", { description: r.conflicts.map((i) => itemLabel(i, called)).join(", ") })
          : toast.success("Your draft now has the live version"),
    );

  // A destination change, named by its tool.
  const moduleOf = (c: Change) => {
    const m = ((c.after ?? c.before) as { module?: string } | null)?.module;
    return m ? catalogue.data?.find((x) => x.name === m) : undefined;
  };
  const title = (c: Change) => {
    const m = moduleOf(c);
    return m ? `${m.title} (${c.item.slice("destinations.".length)})` : itemLabel(c.item, called);
  };
  // B227: who could approve each waiting change. None means the author is stuck, and says how to get unstuck.
  const others = (c: Change) => (d.approvers ?? []).filter((a) => !c.editedBy.includes(a));
  const stuck = waiting.some((c) => others(c).length === 0);
  const names = [...new Set(waiting.flatMap(others))];
  const status = confirming
    ? `${plural(issues, "event")} in the preview would be refused by the tool and not sent. Publish anyway?`
    : d.rebaseNeeded
      ? "A newer version went live"
      : stuck
        ? waiting.some((c) => c.editedBy.includes(me.email) && (d.approvers ?? []).includes(me.email))
          ? "You made this change, so someone else approves it. Make another member an approver, or turn approval off in Settings."
          : "No one else can approve this yet. Make another member an approver, or turn approval off in Settings."
        : waiting.length
          ? `Waiting for ${names.length > 2 ? `${names.slice(0, 2).join(", ")} or another approver` : names.join(" or ")} to approve`
          : "Nothing goes live until you publish";

  const panel = (
          <div className="max-h-[min(70dvh,44rem)] overflow-y-auto overscroll-contain bg-card px-4 py-5 text-card-foreground md:px-6">
            {d.rebaseNeeded && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-caution/40 bg-caution/10 px-4 py-3 text-sm">
                <p className="flex items-center gap-2">
                  <GitBranch className="size-4 text-caution" />
                  Version {d.published} went live after this draft started. Bring it in before you publish.
                </p>
                <Button variant="outline" size="sm" disabled={busy || !can(ws, "edit")} onClick={rebase}>
                  Bring in the live version
                </Button>
              </div>
            )}
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-4">
              {d.changes.map((c) => (
                <li key={c.item} className="flex items-start gap-3">
                  <Checkbox
                    id={`pick-${c.item}`}
                    checked={!left.has(c.item)}
                    onCheckedChange={(on) =>
                      setLeft((x) => {
                        const n = new Set(x);
                        if (on) n.delete(c.item);
                        else n.add(c.item);
                        return n;
                      })
                    }
                    className="mt-0.5"
                    aria-label={`Publish ${itemLabel(c.item, called)}`}
                  />
                  <div className="min-w-0 flex-1">
                    <label htmlFor={`pick-${c.item}`} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{title(c)}</span>
                      <Badge variant={c.change === "removed" ? "destructive" : "secondary"}>{CHANGE[c.change]}</Badge>
                    </label>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      By {c.editedBy.join(", ") || "someone"}
                      {needsApproval(d, c) && (c.approvedBy.length ? `. Approved by ${c.approvedBy.join(", ")}` : others(c).length ? `. Waiting for ${others(c).join(" or ")}` : ". No one else can approve it")}
                    </p>
                    <Fields c={c} module={moduleOf(c)} />
                  </div>
                  {can(ws, "edit") && (
                    <Confirm title={`Discard ${title(c)}?`} description={c.change === "added" ? "It was never live, so it goes away." : "It goes back to how it is live now."} action="Discard" onConfirm={() => discard([c])}>
                      <Button variant="ghost" size="sm" disabled={busy} className="shrink-0 text-muted-foreground" aria-label={`Discard ${title(c)}`}>
                        <Undo2 /> Discard
                      </Button>
                    </Confirm>
                  )}
                </li>
              ))}
            </ul>
            {d.warnings.length > 0 && (
              <ul aria-label="Before you publish" className="mt-5 grid gap-2">
                {d.warnings.map((w) => (
                  <li key={w.item} className="flex gap-2 rounded-md border border-caution/40 bg-caution/10 px-3 py-2 text-sm">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" />
                    <span>
                      <span className="font-medium">{itemLabel(w.item, called)}.</span> {w.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {preview.data && preview.data.destinations.length > 0 && <PreviewList p={preview.data} catalogue={catalogue.data ?? []} />}
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Note for the history (optional)" aria-label="Publish note" className="min-w-0 flex-1 basis-60" />
              {can(ws, "edit") && d.changes.length > 1 && (
                <Confirm title={`Discard all ${d.changes.length} changes?`} description="Everything goes back to how it is live now. This can't be undone." action="Discard all" onConfirm={() => discard()}>
                  <Button variant="outline" disabled={busy} className="text-fault hover:text-fault">
                    Discard all
                  </Button>
                </Confirm>
              )}
            </div>
          </div>
  );
  const strip = (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 md:px-5">
          <p className="min-w-0 flex-1 basis-56 text-sm">
            <span className="font-semibold">
              <span key={d.revision} className={cn("inline-block tabular-nums", bumped === d.revision && "animate-pop")}>
                {d.changes.length}
              </span>{" "}
              {d.changes.length === 1 ? "unpublished change" : "unpublished changes"}
            </span>
            <span className="opacity-80">. {status}</span>
          </p>
          <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" className="text-draft-foreground hover:bg-white/10 hover:text-draft-foreground" onClick={() => setOpen((o) => !o)}>
            {open ? <ChevronDown /> : <ChevronUp />}
            {open ? "Hide changes" : "Review changes"}
          </Button>
          {stuck && ws.role === "owner" && (
            <Button asChild variant="ghost" size="sm" className="text-draft-foreground hover:bg-white/10 hover:text-draft-foreground">
              <Link to={`${path}/settings`}>Settings</Link>
            </Button>
          )}
          {mayApprove && toApprove.length > 0 && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={approve}>
              Approve {plural(toApprove.length, "change")}
            </Button>
          )}
          {can(ws, "edit") && (
            <Button size="sm" className="bg-draft-foreground text-draft hover:bg-draft-foreground/90" disabled={busy || picked.length === 0 || d.rebaseNeeded || waiting.length > 0} onClick={publish}>
              {confirming ? `Publish with ${plural(issues, "issue")}` : picked.length === d.changes.length ? "Publish" : `Publish ${picked.length} of ${d.changes.length}`}
            </Button>
          )}
          </div>
        </div>
  );
  // Open, the changes grow up out of the bar in a dialog laid over it, so the page behind dims and holds still.
  // Kept after close, so the panel folds back to where it opened.
  if (open && bar.current) placed.current = bar.current.getBoundingClientRect();
  const at = placed.current;

  return (
    <section ref={bar} aria-label="Unpublished changes" className="animate-in fade-in slide-in-from-bottom-4 duration-300">
      <div className="overflow-hidden rounded-xl bg-draft text-draft-foreground shadow-[0_12px_32px_-12px_rgb(24_35_58/0.45)]">{strip}</div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          style={at && { left: at.left, width: at.width, bottom: innerHeight - at.bottom }}
          className="top-auto max-w-none origin-bottom translate-x-0 translate-y-0 gap-0 overflow-hidden rounded-xl border-0 bg-draft p-0 text-draft-foreground shadow-[0_12px_32px_-12px_rgb(24_35_58/0.45)] sm:max-w-none"
        >
          <DialogTitle className="sr-only">Unpublished changes</DialogTitle>
          <div className="max-h-[min(70dvh,44rem)] overflow-y-auto overscroll-contain bg-card px-4 py-5 text-card-foreground md:px-6">
            {d.rebaseNeeded && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-caution/40 bg-caution/10 px-4 py-3 text-sm">
                <p className="flex items-center gap-2">
                  <GitBranch className="size-4 text-caution" />
                  Version {d.published} went live after this draft started. Bring it in before you publish.
                </p>
                <Button variant="outline" size="sm" disabled={busy || !can(ws, "edit")} onClick={rebase}>
                  Bring in the live version
                </Button>
              </div>
            )}
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-4">
              {d.changes.map((c) => (
                <li key={c.item} className="flex items-start gap-3">
                  <Checkbox
                    id={`pick-${c.item}`}
                    checked={!left.has(c.item)}
                    onCheckedChange={(on) =>
                      setLeft((x) => {
                        const n = new Set(x);
                        if (on) n.delete(c.item);
                        else n.add(c.item);
                        return n;
                      })
                    }
                    className="mt-0.5"
                    aria-label={`Publish ${itemLabel(c.item, called)}`}
                  />
                  <div className="min-w-0 flex-1">
                    <label htmlFor={`pick-${c.item}`} className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{title(c)}</span>
                      <Badge variant={c.change === "removed" ? "destructive" : "secondary"}>{CHANGE[c.change]}</Badge>
                    </label>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      By {c.editedBy.join(", ") || "someone"}
                      {needsApproval(d, c) && (c.approvedBy.length ? `. Approved by ${c.approvedBy.join(", ")}` : others(c).length ? `. Waiting for ${others(c).join(" or ")}` : ". No one else can approve it")}
                    </p>
                    <Fields c={c} module={moduleOf(c)} />
                  </div>
                  {can(ws, "edit") && (
                    <Confirm title={`Discard ${title(c)}?`} description={c.change === "added" ? "It was never live, so it goes away." : "It goes back to how it is live now."} action="Discard" onConfirm={() => discard([c])}>
                      <Button variant="ghost" size="sm" disabled={busy} className="shrink-0 text-muted-foreground" aria-label={`Discard ${title(c)}`}>
                        <Undo2 /> Discard
                      </Button>
                    </Confirm>
                  )}
                </li>
              ))}
            </ul>
            {d.warnings.length > 0 && (
              <ul aria-label="Before you publish" className="mt-5 grid gap-2">
                {d.warnings.map((w) => (
                  <li key={w.item} className="flex gap-2 rounded-md border border-caution/40 bg-caution/10 px-3 py-2 text-sm">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" />
                    <span>
                      <span className="font-medium">{itemLabel(w.item, called)}.</span> {w.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {preview.data && preview.data.destinations.length > 0 && <PreviewList p={preview.data} catalogue={catalogue.data ?? []} />}
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Note for the history (optional)" aria-label="Publish note" className="min-w-0 flex-1 basis-60" />
              {can(ws, "edit") && d.changes.length > 1 && (
                <Confirm title={`Discard all ${d.changes.length} changes?`} description="Everything goes back to how it is live now. This can't be undone." action="Discard all" onConfirm={() => discard()}>
                  <Button variant="outline" disabled={busy} className="text-fault hover:text-fault">
                    Discard all
                  </Button>
                </Confirm>
              )}
            </div>
          </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 md:px-5">
          <p className="min-w-0 flex-1 basis-56 text-sm">
            <span className="font-semibold">
              <span key={d.revision} className={cn("inline-block tabular-nums", bumped === d.revision && "animate-pop")}>
                {d.changes.length}
              </span>{" "}
              {d.changes.length === 1 ? "unpublished change" : "unpublished changes"}
            </span>
            <span className="opacity-80">. {status}</span>
          </p>
          <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" className="text-draft-foreground hover:bg-white/10 hover:text-draft-foreground" onClick={() => setOpen((o) => !o)}>
            {open ? <ChevronDown /> : <ChevronUp />}
            {open ? "Hide changes" : "Review changes"}
          </Button>
          {stuck && ws.role === "owner" && (
            <Button asChild variant="ghost" size="sm" className="text-draft-foreground hover:bg-white/10 hover:text-draft-foreground">
              <Link to={`${path}/settings`}>Settings</Link>
            </Button>
          )}
          {mayApprove && toApprove.length > 0 && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={approve}>
              Approve {plural(toApprove.length, "change")}
            </Button>
          )}
          {can(ws, "edit") && (
            <Button size="sm" className="bg-draft-foreground text-draft hover:bg-draft-foreground/90" disabled={busy || picked.length === 0 || d.rebaseNeeded || waiting.length > 0} onClick={publish}>
              {confirming ? `Publish with ${plural(issues, "issue")}` : picked.length === d.changes.length ? "Publish" : `Publish ${picked.length} of ${d.changes.length}`}
            </Button>
          )}
          </div>
        </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

type Side = { skip: string } | { payload: unknown; issues: { field: string; message: string }[] } | null;
type Preview = { destinations: { name: string; module: string; issues: number; events: { eventId: string; event: string; published: Side; draft: Side }[] }[] };

const shown = (s: Side) => (s === null ? "Not sent" : "skip" in s ? `Skipped: ${s.skip}` : JSON.stringify(s.payload, null, 2));

// B126: what each changed destination would get for its recent events, before and after.
function PreviewList({ p, catalogue }: { p: Preview; catalogue: Module[] }) {
  return (
    <section aria-label="Preview" className="mt-6">
      <h3 className="text-sm font-semibold">Preview on recent events</h3>
      <p className="text-xs text-muted-foreground">Nothing is sent from here. An issue is an event the tool would refuse.</p>
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
        {p.destinations.map((d) => (
          <Collapsible key={d.name} className="rounded-md border">
            <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2 text-left text-sm">
              <span className="font-medium">{catalogue.find((m) => m.name === d.module)?.title ?? d.name}</span>
              <span className="text-muted-foreground">{plural(d.events.length, "recent event")}</span>
              {d.issues > 0 ? (
                <Badge variant="destructive" className="ml-auto">
                  {plural(d.issues, "issue")}
                </Badge>
              ) : (
                <span className="ml-auto text-xs text-flow">No issues</span>
              )}
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 border-t px-3 py-3">
                {d.events.slice(0, 5).map((e) => (
                  <li key={e.eventId}>
                    <p className="mb-1 text-sm font-medium">{e.event}</p>
                    {e.draft && "issues" in e.draft && e.draft.issues.length > 0 && (
                      <ul className="mb-1.5 text-sm text-destructive">
                        {e.draft.issues.map((i) => (
                          <li key={i.field}>
                            {i.field}: {i.message}
                          </li>
                        ))}
                      </ul>
                    )}
                    <div className="grid grid-cols-[minmax(0,1fr)] gap-2 md:grid-cols-2">
                      <div>
                        <p className="mb-1 text-xs text-muted-foreground">Now</p>
                        <pre className="max-h-60 overflow-auto rounded bg-muted p-2 font-mono text-xs" aria-label={`Published payload for ${e.event}`}>
                          {shown(e.published)}
                        </pre>
                      </div>
                      <div>
                        <p className="mb-1 text-xs text-muted-foreground">After publishing</p>
                        <pre className="max-h-60 overflow-auto rounded bg-muted p-2 font-mono text-xs" aria-label={`Draft payload for ${e.event}`}>
                          {shown(e.draft)}
                        </pre>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        ))}
      </div>
    </section>
  );
}
