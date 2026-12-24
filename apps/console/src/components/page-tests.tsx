import type { PageTest, TestArm as Arm } from "@olanva/api-types";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Hourglass, Trophy, X } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { call, get } from "@/lib/api";
import { ago, count, plural } from "@/lib/format";
import { money, percent, share, type LandingPage, type Side } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { can, showError, useWorkspace } from "@/lib/workspace";

// A page as someone says it. Its campaign tags are for counting, and say nothing of which page it is.
const bare = (url: string) => {
  const u = URL.parse(url);
  const tags = [...(u?.searchParams.keys() ?? [])].filter((k) => k.startsWith("utm_"));
  for (const k of tags) u!.searchParams.delete(k);
  return (u?.href ?? url).replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
};
const rate = (x: Arm) => share(x.did, x.visitors);

// What is known so far, in a sentence a person can act on.
function says(t: PageTest): string {
  const did = t.side === "leads" ? "became a lead" : "bought";
  if (t.state === "early") return `Too early to say. It needs at least 100 visitors on each page, and 20 who ${did}.`;
  if (t.state === "close")
    return "No clear winner yet. Leave it running, or keep either one if it has run long enough for you.";
  const [win, lose] = t.state === "a" ? [t.a, t.b] : [t.b, t.a];
  const times = rate(win) / rate(lose);
  const more = rate(lose)
    ? `${times >= 2 ? `${count(Math.round(times * 10) / 10)} times as many` : `${percent(times - 1)} more`} of its visitors ${did}`
    : `its visitors ${did}, and the other's didn't`;
  return `${bare(win.url)} does better: ${more}. Chance alone would do this less than 1 time in ${count(Math.max(20, Math.min(1000, Math.floor(1 / Math.max(t.chance!, 0.001)))))}.`;
}

// B335: two pages behind one link, side by side.
export function PageTests() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const list =
    useQuery({
      queryKey: ["page-tests", path],
      queryFn: () => get<{ tests: PageTest[] }>(`${path}/page-tests`).then((r) => r.tests),
      refetchInterval: 60_000,
    }).data ?? [];
  if (!list.length) return null;
  const again = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["page-tests", path] }),
      qc.invalidateQueries({ queryKey: ["short-links", path] }),
    ]);
  const end = (t: PageTest, keep: "a" | "b") =>
    void call("POST", `${path}/page-tests/${t.id}/end`, { keep }).then(async () => {
      await again();
      toast.success(`Everyone gets ${bare(t[keep].url)} now`);
    }, showError);
  return (
    <ul aria-label="Tests" className="mb-6 grid grid-cols-[minmax(0,1fr)] gap-4">
      {list.map((t) => (
        <li key={t.id} aria-label={t.name} className="rounded-xl border bg-card p-5 md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h2 className="text-xl font-semibold">{t.name}</h2>
              <p className="text-sm text-muted-foreground">
                {t.endedAt ? `Ended ${ago(t.endedAt)}` : `Testing two pages, started ${ago(t.startedAt)}`}
              </p>
            </div>
            {t.endedAt ? (
              can(ws, "edit") && (
                <Confirm
                  title={`Remove ${t.name}?`}
                  description="Only the result. Its link goes on working."
                  action="Remove"
                  onConfirm={() => void call("DELETE", `${path}/page-tests/${t.id}`).then(again, showError)}
                >
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${t.name}`}>
                    <X />
                  </Button>
                </Confirm>
              )
            ) : (
              <div className="flex max-w-full min-w-0 items-center gap-1 rounded-lg bg-secondary py-1 pr-1 pl-3">
                <span className="min-w-0 truncate text-sm font-semibold">{bare(t.url)}</span>
                <CopyButton value={t.url} label={`Copy the link of ${t.name}`} text="Copy" />
              </div>
            )}
          </div>
          {!t.endedAt && !t.a.visitors && !t.b.visitors && (
            <p className="mt-3 max-w-[68ch]">
              Put this link in your ad, email or post. Half of the people who open it get each page.{" "}
              <Link
                to={`/w/${ws.id}/links?${new URLSearchParams({ page: t.url })}`}
                className="underline underline-offset-4"
              >
                Tag it first
              </Link>{" "}
              so the campaign gets its credit.
            </p>
          )}
          <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2">
            {(["a", "b"] as const).map((k) => {
              const x = t[k];
              const won = t.kept === k || (!t.endedAt && t.state === k);
              return (
                <div key={k} className={cn("rounded-lg border px-4 py-3.5", won && "border-flow bg-flow-soft")}>
                  <p className="flex min-w-0 items-center gap-1.5 text-sm">
                    {won &&
                      (t.kept ? (
                        <Check className="size-4 shrink-0 text-flow" aria-hidden />
                      ) : (
                        <Trophy className="size-4 shrink-0 text-flow" aria-hidden />
                      ))}
                    <span className="truncate font-medium">{bare(x.url)}</span>
                    {t.kept === k && <span className="shrink-0 text-muted-foreground">kept</span>}
                  </p>
                  <p className="mt-1.5 font-display text-2xl leading-tight font-semibold tabular-nums">
                    {percent(rate(x))}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {count(x.did)} of {plural(x.visitors, "visitor")} {t.side === "leads" ? "became a lead" : "bought"}
                    {x.sales > 0 && `, ${money(x.sales, t.currency)}`}
                  </p>
                  {!t.endedAt && can(ws, "edit") && (
                    <Confirm
                      title={`Send everyone to ${bare(x.url)}?`}
                      description="The test ends. The link stays the same, so your ads and emails need no change."
                      action="Keep this page"
                      onConfirm={() => end(t, k)}
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-3"
                        aria-label={`Keep this page, ${bare(x.url)}`}
                      >
                        Keep this page
                      </Button>
                    </Confirm>
                  )}
                </div>
              );
            })}
          </div>
          {!t.endedAt && (
            <p className="mt-3 flex gap-2">
              {t.state === "a" || t.state === "b" ? (
                <Trophy className="mt-1 size-4 shrink-0 text-flow" aria-hidden />
              ) : (
                <Hourglass className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="max-w-[72ch] min-w-0 wrap-anywhere">{says(t)}</span>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

const OTHER = "other";
// Against another page on the list, or any address.
export function StartTest({
  page,
  pages,
  onClose,
}: {
  page: LandingPage | undefined;
  pages: LandingPage[];
  onClose: () => void;
}) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const others = pages.filter((p) => p.id !== page?.id);
  const [picked, setPicked] = useState<string>();
  const [side, setSide] = useState<Side>("shop");
  const [busy, setBusy] = useState(false);
  const against = picked ?? others[0]?.id ?? OTHER;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = String(new FormData(e.currentTarget).get("url") ?? "").trim();
    const b =
      against === OTHER
        ? /^https?:\/\//i.test(typed)
          ? typed
          : `https://${typed}`
        : others.find((p) => p.id === against)!.url;
    const name = `${page!.name} or ${against === OTHER ? bare(b) : others.find((p) => p.id === against)!.name}`.slice(
      0,
      100,
    );
    setBusy(true);
    try {
      await call("POST", `${path}/page-tests`, { name, a: page!.url, b, ...(ws.kind === "both" && { side }) });
      await qc.invalidateQueries({ queryKey: ["page-tests", path] });
      onClose();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={!!page} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Test {page?.name} against another page</DialogTitle>
          <DialogDescription>
            You get one link. Half of the people who open it get each page, and Olanva says which one does better.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="grid gap-4">
          {others.length > 0 && (
            <Field>
              <FieldLabel htmlFor="against">Against</FieldLabel>
              <Select value={against} onValueChange={setPicked}>
                <SelectTrigger id="against" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {others.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={OTHER}>A page not on the list</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          {against === OTHER && (
            <TextField
              label="Its address"
              name="url"
              placeholder="lp.shop.example/spring-2"
              inputMode="url"
              autoCapitalize="off"
              spellCheck={false}
              required
            />
          )}
          {ws.kind === "both" && (
            <Field>
              <FieldLabel htmlFor="wins-by">The better one brings more</FieldLabel>
              <Select value={side} onValueChange={(v) => setSide(v as Side)}>
                <SelectTrigger id="wins-by" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="shop">Orders</SelectItem>
                  <SelectItem value="leads">Leads</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              Start the test
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
