import type { LandingChecked as Checked } from "@olanva/api-types";
import { useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, LayoutTemplate, Link2, MoreHorizontal, Plus, SearchCheck } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { SidePicker } from "@/components/kind-picker";
import { Mark, markOf } from "@/components/logo";
import { PageTests, StartTest } from "@/components/page-tests";
import { RangePicker } from "@/components/range-picker";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useAsked } from "@/lib/asked";
import { call } from "@/lib/api";
import { ago, count, plural } from "@/lib/format";
import {
  money,
  percent,
  PLATFORM,
  share,
  spanOf,
  useLanding,
  useRange,
  type Bringer,
  type LandingPage,
} from "@/lib/insights";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { SendToEngineer } from "@/components/send-to-engineer";
import { useSources } from "@/lib/sources";
import { lost } from "@/lib/missing";

const address = (p: Pick<LandingPage, "site" | "path">) => `${p.site}${p.path === "/" ? "" : p.path}`;

// B331: the pages a business sends people to, what each did, and what a new one still needs.
export function LandingPages() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const { days, view, set } = useRange();
  const q = useLanding(days, view);
  const [adding, setAdding] = useAsked("add");
  const [testing, setTesting] = useState<string>();
  const edit = can(ws, "edit");
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  const r = q.data;
  const again = () => qc.invalidateQueries({ queryKey: ["landing", path] });
  const add = (url: string, name: string) =>
    call("POST", `${path}/landing-pages`, { url, name }).then(async () => {
      setAdding(false);
      await again();
    }, showError);

  return (
    <>
      <PageHeader title="Landing pages" lede="The pages you send people to, and what each one did.">
        {r && r.pages.length > 0 && (
          <>
            <SidePicker views={r.views} side={view} onChange={(v) => set({ side: v === "leads" ? v : null })} />
            <RangePicker days={days} onChange={(d) => set({ days: d })} />
            {edit && (
              <Button onClick={() => setAdding(true)}>
                <Plus /> Add a page
              </Button>
            )}
          </>
        )}
      </PageHeader>
      {!r ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : r.pages.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <LayoutTemplate />
            </EmptyMedia>
            <EmptyTitle>No pages yet</EmptyTitle>
            <EmptyDescription>
              Add one your ads or emails open, on any of your sites. You see who it brought, what they did next and what
              it cost.
            </EmptyDescription>
          </EmptyHeader>
          {edit && (
            <EmptyContent>
              <Button onClick={() => setAdding(true)}>
                <Plus /> Add a page
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <>
          <PageTests />
          <ul
            aria-label="Landing pages"
            className={cn(
              "divide-y rounded-xl border bg-card transition-opacity duration-200",
              q.isPlaceholderData && "opacity-60",
            )}
          >
            {r.pages.map((p) => (
              <Row
                key={p.id}
                p={p}
                kind={r.kind}
                currency={r.currency}
                days={days}
                span={spanOf(r)}
                again={again}
                test={() => setTesting(p.id)}
              />
            ))}
          </ul>
          <StartTest
            key={testing}
            page={r.pages.find((p) => p.id === testing)}
            pages={r.pages}
            onClose={() => setTesting(undefined)}
          />
        </>
      )}
      {edit && r && r.ideas.length > 0 && (
        <section aria-labelledby="ideas" className="mt-6 rounded-xl border bg-card p-5 md:p-6">
          <h2 id="ideas" className="text-xl font-semibold">
            Your links open these too
          </h2>
          <ul className="mt-3 divide-y">
            {r.ideas.map((i) => (
              <li key={address(i)} className="flex items-center gap-4 py-2">
                <p className="min-w-0 flex-1 truncate font-medium">{address(i)}</p>
                <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                  {plural(i.visitors, "visitor")}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Add ${address(i)}`}
                  onClick={() => void add(i.url, "")}
                >
                  <Plus /> Add
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <AddPage open={adding} onOpenChange={setAdding} add={add} />
    </>
  );
}

function AddPage({
  open,
  onOpenChange,
  add,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  add: (url: string, name: string) => Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const url = String(f.get("url")).trim();
    setBusy(true);
    void add(/^https?:\/\//i.test(url) ? url : `https://${url}`, String(f.get("name"))).finally(() => setBusy(false));
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a page</DialogTitle>
          <DialogDescription>
            Made with any tool, on any of your sites. If the site is new to Olanva, the next step says what it needs.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <TextField
            label="Its address"
            name="url"
            placeholder="lp.shop.example/spring"
            inputMode="url"
            autoCapitalize="off"
            spellCheck={false}
            required
            autoFocus
          />
          <TextField
            label="What you call it"
            name="name"
            placeholder="Spring sale"
            hint="Its address, if you leave this empty."
            maxLength={100}
          />
          <Button type="submit" disabled={busy} className="justify-self-end">
            {busy && <Spinner />} Add it
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type RowProps = {
  p: LandingPage;
  kind: "shop" | "leads";
  currency: string | null;
  days: string;
  span: string;
  again: () => Promise<unknown>;
  test: () => void;
};
function Row({ p, kind, currency, days, span, again, test }: RowProps) {
  const { ws, path } = useWorkspace();
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const leads = kind === "leads";
  const did = leads ? "lead" : "order";
  const link = `/w/${ws.id}/links?${new URLSearchParams({ page: p.url })}`;
  const closer = `/w/${ws.id}/performance?${new URLSearchParams({ days, ...(leads && { side: "leads" }), "only.site": p.site, "only.page": p.path })}`;
  return (
    <li aria-label={p.name} className="px-5 py-5 md:px-6">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate pb-0.5 text-xl leading-snug font-semibold">{p.name}</h2>
          <a
            href={p.url}
            target="_blank"
            rel="noreferrer"
            className="block truncate rounded-sm text-sm text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {address(p)}
          </a>
        </div>
        {can(ws, "edit") && (
          <>
            <Button asChild variant="outline" size="sm" className="max-sm:hidden">
              <Link to={link}>
                <Link2 /> Make a link to it
              </Link>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={`More for ${p.name}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild className="sm:hidden">
                  <Link to={link}>Make a link to it</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to={closer}>Look closer</Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to={`/w/${ws.id}/tracking?${new URLSearchParams({ do: "track", page: p.url })}`}>
                    Track something on it
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={test}>Test it against another page</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setRenaming(true)}>Rename</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(true)}>
                  Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
      {!p.seenAt ? (
        ws.role === "reports" ? (
          <p className="mt-3 text-muted-foreground">Nobody has begun here yet.</p>
        ) : (
          <Setup p={p} again={again} />
        )
      ) : !p.visitors ? (
        <p className="mt-3 text-muted-foreground">
          Nobody began here in {span}. The last visit was {ago(p.seenAt)}.
        </p>
      ) : (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            <Fact term="Visitors" note={`${percent(share(p.quick, p.visits))} left at once`}>
              {count(p.visitors)}
            </Fact>
            <Fact
              term={leads ? "Leads" : "Orders"}
              note={
                p.orders > 0 && p.orders <= p.visitors
                  ? `${percent(share(p.orders, p.visitors))} of visitors`
                  : undefined
              }
            >
              {count(p.orders)}
            </Fact>
            <Fact term={leads ? "Won revenue" : "Sales"}>{money(p.sales, currency)}</Fact>
            <Cost p={p} currency={currency} did={did} />
          </dl>
          {p.campaigns.length > 0 && (
            <ul aria-label={`What brought people to ${p.name}`} className="mt-4 grid gap-1.5 text-sm">
              {p.campaigns.slice(0, 4).map((c) => (
                <Brought key={`${c.platform} ${c.campaign}`} c={c} did={did} currency={currency} />
              ))}
              {p.campaigns.length > 4 && (
                <li>
                  <Link to={closer} className="text-muted-foreground underline underline-offset-4">
                    And {plural(p.campaigns.length - 4, "more campaign")}
                  </Link>
                </li>
              )}
            </ul>
          )}
        </>
      )}
      <Rename open={renaming} onOpenChange={setRenaming} p={p} again={again} />
      <Confirm
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${p.name}?`}
        description="Only from this list. The page stays up, and its visits go on counting in Performance."
        action="Remove"
        onConfirm={() => void call("DELETE", `${path}/landing-pages/${p.id}`).then(again, showError)}
      />
    </li>
  );
}

function Fact({ term, note, children }: { term: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted-foreground">{term}</dt>
      <dd className="font-display text-2xl leading-tight font-semibold tabular-nums">{children}</dd>
      {note && <dd className="mt-0.5 text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}

// What an ad cost can't be split between the pages it opens, so what is left out is said.
function Cost({ p, currency, did }: { p: LandingPage; currency: string | null; did: string }) {
  const apart = p.campaigns.filter((c) => c.costs && c.spend === null).length;
  if (p.spend === null)
    return apart ? (
      <Fact term="Ad cost" note="Its campaigns open other pages too">
        Shared
      </Fact>
    ) : null;
  const got = p.campaigns.reduce((n, c) => n + (c.spend === null ? 0 : c.orders), 0);
  return (
    <Fact
      term="Ad cost"
      note={
        [
          got > 0 && `${money(p.spend / got, currency)} for each ${did} they brought`,
          apart > 0 && `without ${plural(apart, "campaign")} shared with other pages`,
        ]
          .filter(Boolean)
          .join(", ") || undefined
      }
    >
      {money(p.spend, currency)}
    </Fact>
  );
}

function Brought({ c, did, currency }: { c: Bringer; did: string; currency: string | null }) {
  const said = [
    plural(c.visitors, "visitor"),
    c.orders > 0 && plural(c.orders, did),
    c.spend !== null
      ? `cost ${money(c.spend, currency)}`
      : c.costs && c.pages > 1 && `opens ${plural(c.pages - 1, "other page")} too`,
  ].filter(Boolean);
  return (
    <li className="flex min-w-0 items-start gap-2">
      <span className="mt-0.5 grid size-4 shrink-0 place-items-center">
        {c.platform && markOf(c.platform) ? (
          <Mark name={c.platform} />
        ) : (
          <Link2 className="size-4 text-muted-foreground" aria-hidden />
        )}
      </span>
      {c.platform && <span className="sr-only">{PLATFORM[c.platform] ?? c.platform}</span>}
      <span className="min-w-0">
        <span className="mr-2 font-medium break-words">{c.campaign}</span>
        <span className="text-muted-foreground">{said.join(", ")}</span>
      </span>
    </li>
  );
}

// What stands between a new page and its first visit, one thing at a time.
function Setup({ p, again }: { p: LandingPage; again: () => Promise<unknown> }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Checked>();
  const sites = (useSources().data ?? []).filter((s) => s.type === "browser");
  const origin = new URL(p.url).origin;
  const site = sites.find((s) => s.origins.includes(origin));
  const main = sites[0];
  const during = (work: Promise<unknown>) => {
    setBusy(true);
    void work.catch(showError).finally(() => setBusy(false));
  };
  const cover = async () => {
    await call("PATCH", `${path}/sources/${main!.id}`, { origins: [...main!.origins, origin] });
    await Promise.all([qc.invalidateQueries({ queryKey: ["sources", path] }), again()]);
    toast.success(`${p.site} is one of your sites now`);
  };
  const check = async () => {
    setFound(await call<Checked>("POST", `${path}/landing-pages/${p.id}/check`));
    await again();
  };

  if (!p.covered)
    return (
      <Step title={`${p.site} isn't one of your sites yet`}>
        {!main ? (
          <Button asChild size="sm" variant="outline">
            <Link to={`/w/${ws.id}/sources?do=add`}>Add your website first</Link>
          </Button>
        ) : can(ws, "manage") ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => during(cover())}>
            {busy && <Spinner />} Add {p.site}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Ask a workspace owner to add it under Sources.</p>
        )}
      </Step>
    );
  const [ok, says] = !found
    ? [
        false,
        "Nobody has opened it yet, or it doesn't have the tag. Put the tag on it, in your page builder's settings for custom code.",
      ]
    : !found.loads
      ? [false, "The page couldn't be opened. Is it published, and is the address right?"]
      : !found.tag
        ? [false, "The page opens, but the tag isn't on it."]
        : !found.forward
          ? [
              false,
              site?.collectHost
                ? `The tag is there, but ${site.collectHost} doesn't reach Olanva yet.`
                : "The tag is there, but the site doesn't pass /_e/ on to Olanva. If your page builder can't, use a subdomain, under Sources.",
            ]
          : [true, "Everything is in place. Its numbers start with the first visit."];
  return (
    <Step title={ok ? "Ready" : "Waiting for its first visit"} says={says} ok={ok}>
      {can(ws, "edit") && !ok && (
        <>
          {site?.tag && <CopyButton value={site.tag} label="Copy the tag" text="Copy the tag" />}
          <SendToEngineer />
          <Button size="sm" variant="outline" disabled={busy} onClick={() => during(check())}>
            {busy ? <Spinner /> : <SearchCheck />} Check it
          </Button>
          {site && found && !found.forward && found.tag && (
            <Button asChild size="sm" variant="ghost">
              <Link to={`/w/${ws.id}/sources/${site.id}`}>Open the site&apos;s setup</Link>
            </Button>
          )}
        </>
      )}
    </Step>
  );
}

function Step({
  title,
  says,
  ok = false,
  children,
}: {
  title: string;
  says?: string;
  ok?: boolean;
  children?: ReactNode;
}) {
  const Icon = ok ? CircleCheck : CircleAlert;
  return (
    <div className={cn("mt-4 flex gap-3 rounded-lg px-4 py-3", ok ? "bg-flow-soft" : "bg-caution-soft")}>
      <Icon className={cn("mt-0.5 size-5 shrink-0", ok ? "text-flow" : "text-caution")} aria-hidden />
      <div className="min-w-0 flex-1" aria-live="polite">
        <p className="font-semibold">{title}</p>
        {says && <p className="mt-0.5 max-w-[68ch]">{says}</p>}
        <div className="mt-2.5 flex flex-wrap items-center gap-2 empty:hidden">{children}</div>
      </div>
    </div>
  );
}

function Rename({
  open,
  onOpenChange,
  p,
  again,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  p: LandingPage;
  again: () => Promise<unknown>;
}) {
  const { path } = useWorkspace();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void call("PATCH", `${path}/landing-pages/${p.id}`, { name: new FormData(e.currentTarget).get("name") }).then(
      async () => {
        await again();
        onOpenChange(false);
      },
      showError,
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename it</DialogTitle>
          <DialogDescription>{address(p)} stays as it is.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <TextField label="What you call it" name="name" defaultValue={p.name} required maxLength={100} autoFocus />
          <Button type="submit" className="justify-self-end">
            Rename
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
