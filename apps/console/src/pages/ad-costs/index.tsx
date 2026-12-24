import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Megaphone, PencilLine, Plug, Upload, X } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { Confirm } from "@/components/confirm";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { call, get } from "@/lib/api";
import { useAsked } from "@/lib/asked";
import { ago } from "@/lib/format";
import { PLATFORM, money } from "@/lib/insights";
import { cn } from "@/lib/utils";
import { Failed, can, showError, useWorkspace } from "@/lib/workspace";
import { ByHand } from "@/pages/ad-costs/by-hand";
import { FromFile } from "@/pages/ad-costs/from-file";
import { type Costs, type Platform, day, days, local, named } from "@/pages/ad-costs/shared";
import { lost } from "@/lib/missing";

// B272: what each platform's ads cost and how that comes in, connected, by file or written down.
export function AdCostsPage() {
  const { ws, path } = useWorkspace();
  const q = useQuery({
    queryKey: ["ad-costs", path],
    queryFn: () => get<Costs>(`${path}/spend`),
    refetchInterval: 30_000,
  });
  const [params, setParams] = useSearchParams();
  const upload = params.get("upload");
  const [hand, setHand] = useAsked("hand");
  const open = (p: string | null) => setParams(p ? { upload: p } : {}, { replace: true });
  const edit = can(ws, "edit");
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  const a = q.data;
  const most = Math.max(1, ...(a?.platforms.map((p) => p.spend) ?? []));
  const using = (p: Platform) => p.accounts.length > 0 || p.added !== null;
  const mine =
    a?.platforms
      .filter((p) => p.platform !== "other" || using(p))
      .sort((x, y) => Number(using(y)) - Number(using(x)) || y.spend - x.spend) ?? [];
  return (
    <>
      <PageHeader title="Ad costs" lede="What you spend to be seen, so Performance can show what it gives back." />
      {!a ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-8">
          <section aria-labelledby="platforms">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <h2 id="platforms" className="text-lg font-semibold">
                The last 30 days
              </h2>
              {mine.some((p) => p.spend > 0) && (
                <Button asChild variant="outline" size="sm">
                  <Link to="../performance" relative="path">
                    See what they gave back <ArrowRight />
                  </Link>
                </Button>
              )}
            </div>
            <ul className="divide-y rounded-xl border bg-card" aria-label="Ad platforms">
              {mine.map((p) => (
                <li
                  key={p.platform}
                  className="grid items-center gap-x-6 gap-y-3 px-5 py-4 md:grid-cols-[14rem_minmax(0,1fr)_auto]"
                >
                  <div className="flex items-center gap-3">
                    <Logo
                      name={p.platform}
                      title={named(p.platform)}
                      icon={p.platform === "other" ? Megaphone : undefined}
                      className={cn(!using(p) && "opacity-70 grayscale")}
                    />
                    <div>
                      <p className={cn("font-semibold", !using(p) && "font-medium text-muted-foreground")}>
                        {named(p.platform)}
                      </p>
                      <How p={p} />
                    </div>
                  </div>
                  {using(p) ? (
                    <div className="flex min-w-0 items-center gap-3">
                      <span
                        aria-hidden
                        className="h-3 rounded-r-sm bg-flow transition-[width] duration-500 ease-out"
                        style={{ width: `${Math.max(p.spend ? 0.5 : 0, (p.spend / most) * 70)}%` }}
                      />
                      <span className="whitespace-nowrap">
                        <span className="text-lg font-semibold">{money(p.spend, a.currency)}</span>
                        {p.unrated.length > 0 && (
                          <span className="text-sm text-caution">
                            {" "}
                            and {p.unrated.map((u) => money(u.amount, u.currency)).join(", ")} with no rate
                          </span>
                        )}
                      </span>
                    </div>
                  ) : (
                    <span className="hidden md:block" />
                  )}
                  <div className="flex flex-wrap gap-2 md:justify-end">
                    {p.module && !p.accounts.length && can(ws, "manage") && (
                      <Button asChild size="sm" variant="outline">
                        <Link
                          to={`../sources?add=${p.module}`}
                          relative="path"
                          aria-label={`Connect ${named(p.platform)}`}
                        >
                          <Plug /> Connect
                        </Link>
                      </Button>
                    )}
                    {edit && !p.accounts.length && p.platform !== "other" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => open(p.platform)}
                        aria-label={`Upload a file from ${named(p.platform)}`}
                      >
                        <Upload /> Upload a file
                      </Button>
                    )}
                    {p.accounts.some((x) => x.error) && (
                      <Button asChild size="sm">
                        <Link to={`../sources/${p.accounts.find((x) => x.error)!.id}`} relative="path">
                          Fix it
                        </Link>
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
          {edit && (
            <section
              aria-label="Costs from anywhere else"
              className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-dashed px-5 py-4"
            >
              <PencilLine className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              <p className="min-w-0 flex-1 basis-72">
                <span className="font-semibold">Paid an influencer, a podcast or for a billboard?</span> Write down what
                it cost, and see what it brought next to your ads.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => setHand(true)}>
                  Write one down
                </Button>
                <Button variant="outline" onClick={() => open("other")}>
                  Upload a list
                </Button>
              </div>
            </section>
          )}
          {a.added.length > 0 && <Added list={a.added} edit={edit} />}
        </div>
      )}
      <Dialog open={!!upload && edit && upload in PLATFORM} onOpenChange={(x) => !x && open(null)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          {upload && <FromFile key={upload} platform={upload} close={() => open(null)} />}
        </DialogContent>
      </Dialog>
      <Dialog open={hand} onOpenChange={setHand}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
          <ByHand close={() => setHand(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}

// How a platform's costs come in, and whether they are up to date.
function How({ p }: { p: Platform }) {
  const wrong = p.accounts.find((a) => a.error);
  if (wrong) return <p className="text-sm text-fault">The last read failed</p>;
  if (p.accounts.length)
    return (
      <p className="text-sm text-muted-foreground">
        {p.accounts[0]!.readAt ? `Connected, read ${ago(p.accounts[0]!.readAt)}` : "Connected, reading now"}
      </p>
    );
  if (!p.added) return <p className="text-sm text-muted-foreground">Not added</p>;
  const old = p.platform !== "other" && p.added < local(Date.now() - 3 * 86_400_000);
  return (
    <p className={cn("text-sm", old ? "text-caution" : "text-muted-foreground")}>
      {p.added > local(Date.now()) ? "Added" : `Added up to ${day(p.added)}`}
    </p>
  );
}

function Added({ list, edit }: { list: Costs["added"]; edit: boolean }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const remove = async (x: Costs["added"][number]) => {
    try {
      await call("POST", `${path}/spend/remove`, { source: x.source, campaign: x.id });
      toast.success(`Removed ${x.campaign}`);
      void qc.invalidateQueries({ queryKey: ["ad-costs", path] });
    } catch (err) {
      showError(err);
    }
  };
  return (
    <section aria-labelledby="added">
      <h2 id="added" className="mb-3 text-lg font-semibold">
        Costs you added
      </h2>
      <ul className="divide-y rounded-xl border bg-card" aria-label="Costs you added">
        {list.map((x) => (
          <li key={`${x.source} ${x.id} ${x.currency}`} className="flex items-center gap-4 py-3 pr-3 pl-5">
            <p className="min-w-0 flex-1">
              <span className="block truncate font-medium">{x.campaign}</span>
              <span className="block text-sm text-muted-foreground">
                {x.platform === "other" ? "" : `${named(x.platform)}, `}
                {days(x.from, x.to)}
              </span>
            </p>
            <p className="font-medium">{money(x.amount, x.currency)}</p>
            {edit && (
              <Confirm
                title={`Remove what ${x.campaign} cost?`}
                description="Performance stops counting it, for every day it was for."
                action="Remove"
                onConfirm={() => void remove(x)}
              >
                <Button variant="ghost" size="icon" aria-label={`Remove ${x.campaign}`}>
                  <X />
                </Button>
              </Confirm>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
