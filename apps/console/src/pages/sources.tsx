import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ChevronRight, FileSpreadsheet, Globe, Plus, Server, Webhook, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { FieldGroup } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { TextField } from "@/components/text-field";
import { PageHeader } from "@/app/shell";
import { call, get, mayUse, type Connector, type RemovedSource, type Source } from "@/lib/api";
import { ago, count, sourceName } from "@/lib/format";
import { money } from "@/lib/insights";
import { useAsked } from "@/lib/asked";
import { Logo } from "@/components/logo";
import { MakerBadge } from "@/components/maker-badge";
import { cn } from "@/lib/utils";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { Reveal } from "@/components/reveal";
import { AppForm, NAME, useConnectors } from "./source";

const HOOKS = ["any-webhook", "signed-webhook"];

export const useSources = (refetchInterval?: number) => {
  const { path, ws } = useWorkspace();
  return useQuery({
    queryKey: ["sources", path],
    enabled: ws.role !== "reports",
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
    ...(refetchInterval && { refetchInterval }),
  });
};

const ownIcon = (s: Pick<Source, "type" | "module">): LucideIcon | undefined =>
  s.type === "browser"
    ? Globe
    : s.type === "server"
      ? Server
      : HOOKS.includes(s.module ?? "")
        ? Webhook
        : s.module === "csv"
          ? FileSpreadsheet
          : undefined;
// Where events come from: an app by its logo, anything of their own by what it is.
export function SourceLogo({
  s,
  title,
  className,
}: {
  s: Pick<Source, "type" | "module">;
  title?: string | undefined;
  className?: string;
}) {
  return <Logo name={s.module ?? undefined} title={title} icon={ownIcon(s)} className={className ?? ""} />;
}
const host = (o: string) => o.replace(/^https?:\/\//, "");

// What a source is, in a few words.
export function sourceKind(s: Source, connectors: Connector[] | undefined): string {
  if (s.type === "browser") return s.origins.map(host).join(", ");
  if (s.type === "server") return "Your server";
  if (s.module === "csv") return s.cost ? "Ad costs you added" : "From a file";
  return connectors?.find((c) => c.name === s.module)?.title ?? "Connected app";
}

// B224: where events come from, and whether each is sending.
export function Sources() {
  const { ws } = useWorkspace();
  const q = useSources(30_000);
  const connectors = useConnectors();
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const list = q.data ?? [];
  return (
    <>
      <PageHeader title="Sources" lede="Where your events come from.">
        {can(ws, "edit") && list.length > 0 && <AddSource />}
      </PageHeader>
      {q.data && list.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Globe />
            </EmptyMedia>
            <EmptyTitle>No sources yet</EmptyTitle>
            <EmptyDescription>
              Start with your website. Each visit, click and order then shows up under Live events.
            </EmptyDescription>
          </EmptyHeader>
          {can(ws, "edit") && (
            <EmptyContent>
              <AddSource />
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <ItemGroup aria-label="Sources" className="rounded-xl border bg-card">
          {list.map((s, i) => {
            return (
              <div role="listitem" key={s.id}>
                {i > 0 && <ItemSeparator />}
                <Item asChild className="flex-nowrap rounded-none max-sm:flex-wrap">
                  <Link to={s.id}>
                    <SourceLogo s={s} title={connectors.data?.find((x) => x.name === s.module)?.title} />
                    <ItemContent className="min-w-0 gap-0.5">
                      <ItemTitle className="text-base">{sourceName(s.name)}</ItemTitle>
                      <ItemDescription className="truncate">{sourceKind(s, connectors.data)}</ItemDescription>
                    </ItemContent>
                    <ItemActions className="gap-3 max-sm:basis-full max-sm:pl-13">
                      <Activity s={s} />
                      <ChevronRight className="size-4 text-muted-foreground max-sm:hidden" />
                    </ItemActions>
                  </Link>
                </Item>
              </div>
            );
          })}
        </ItemGroup>
      )}
      <Removed connectors={connectors.data} />
    </>
  );
}

// B342: what brings nothing in any more. What it brought is still in every report.
function Removed({ connectors }: { connectors: Connector[] | undefined }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["sources", path, "removed"],
    queryFn: () => get<{ removed: RemovedSource[] }>(`${path}/sources`).then((r) => r.removed),
  });
  const [busy, setBusy] = useState(false);
  if (!q.data?.length) return null;
  async function back(s: RemovedSource) {
    setBusy(true);
    try {
      await call("POST", `${path}/sources/${s.id}/back`);
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      toast.success(`${sourceName(s.name)} is back`);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Reveal label={`Removed (${q.data.length})`} className="mt-6">
      <ul aria-label="Removed sources" className="mt-2 divide-y rounded-xl border bg-card">
        {q.data.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <SourceLogo s={s} title={connectors?.find((c) => c.name === s.module)?.title} />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{sourceName(s.name)}</p>
              <p className="text-sm text-muted-foreground">
                Removed {ago(s.removedAt)}. What it brought stays in your reports.
                {!s.canReturn && " Its key was deleted, so connect it again to go on."}
              </p>
            </div>
            {s.canReturn && can(ws, "manage") && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void back(s)}>
                Put it back
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Reveal>
  );
}

export function Activity({ s, className }: { s: Source; className?: string }) {
  if (s.pausedAt) return <span className={cn("text-draft", className)}>Paused</span>;
  if (s.cost)
    return (
      <span className={cn("flex items-center gap-1.5", className)}>
        <span
          className={cn(
            "size-2 rounded-full",
            s.cost.error ? "bg-fault" : s.cost.readAt ? "bg-flow" : "bg-muted-foreground/40",
          )}
        />
        {s.cost.error ? (
          "Needs a look"
        ) : s.cost.spend ? (
          <span>
            {money(s.cost.spend, s.cost.currency)} <span className="text-muted-foreground">in 30 days</span>
          </span>
        ) : (
          <span className="text-muted-foreground">
            {s.cost.readAt ? "No spend in 30 days" : "Reading for the first time"}
          </span>
        )}
      </span>
    );
  if (s.asks) return <span className={cn("text-muted-foreground", className)}>Asks visitors</span>;
  if (s.page)
    return (
      <span className={cn("flex items-center gap-1.5", className)}>
        <span className={cn("size-2 rounded-full", s.page.month ? "bg-flow" : "bg-muted-foreground/40")} />
        {s.page.month ? (
          <span>
            {count(s.page.month)} <span className="text-muted-foreground">in 30 days</span>
          </span>
        ) : (
          <span className="text-muted-foreground">{s.page.at ? "None in 30 days" : "None yet"}</span>
        )}
      </span>
    );
  if (!s.lastEventAt)
    return (
      <span className={cn("text-muted-foreground", className)}>
        {s.everSent ? "Quiet for over a week" : s.type === "browser" ? "Not set up yet" : "Nothing yet"}
      </span>
    );
  return (
    <span className={cn("flex items-center gap-1.5", className)}>
      <span className={cn("size-2 rounded-full", s.lastDay > 0 ? "bg-flow" : "bg-muted-foreground/40")} />
      {s.lastDay > 0 ? (
        <span>
          {count(s.lastDay)} {s.lastDay === 1 ? "event" : "events"}{" "}
          <span className="text-muted-foreground">in the last day</span>
        </span>
      ) : (
        <span className="text-muted-foreground">Last event {ago(s.lastEventAt)}</span>
      )}
    </span>
  );
}

type Pick_ = { kind: "browser" | "server" } | { kind: "app"; module: Connector };

// One catalogue for every kind of source, like adding a destination.
// Only an owner adds a site, server or app. A marketer may import a file.
export function AddSource() {
  const { ws } = useWorkspace();
  const manage = can(ws, "manage");
  // Only the ones an admin lets this workspace use (B245).
  const all = useConnectors();
  const connectors = { data: all.data?.filter((c) => mayUse(c, ws.id)) };
  const navigate = useNavigate();
  const [open, setOpen] = useAsked("add");
  const [picked, setPicked] = useState<Pick_>();
  const [search, setSearch] = useState("");
  const apps = (connectors.data ?? []).filter((c) => !HOOKS.includes(c.name));
  const [any, signed] = HOOKS.map((n) => connectors.data?.find((c) => c.name === n));
  // The tools page sends an owner here with the app picked (B244).
  const [params, setParams] = useSearchParams();
  const add = params.get("add");
  const asked = manage ? connectors.data?.find((c) => c.name === add) : undefined;
  useEffect(() => {
    if (!asked) return;
    setPicked({ kind: "app", module: asked });
    setOpen(true);
    setParams({}, { replace: true });
  }, [asked, setOpen, setParams]);
  const row = (
    Icon: LucideIcon | string,
    title: string,
    what: string,
    value: string,
    onSelect: () => void,
    plugin = false,
  ) => (
    <CommandItem key={value} value={value} onSelect={onSelect} className="gap-3 py-2">
      {typeof Icon === "string" ? (
        <Logo name={Icon} title={title} className="size-8" />
      ) : (
        <Logo name={undefined} icon={Icon} className="size-8" />
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{what}</span>
      </span>
      {plugin && <MakerBadge plugin className="ml-auto" />}
    </CommandItem>
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setPicked(undefined);
          setSearch("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus /> Add source
        </Button>
      </DialogTrigger>
      <DialogContent
        className={picked ? "max-h-[90dvh] overflow-y-auto sm:max-w-lg" : "gap-0 overflow-hidden p-0 sm:max-w-lg"}
      >
        {!picked ? (
          <>
            <DialogHeader className="px-5 pt-5 pb-3">
              <DialogTitle>Add source</DialogTitle>
              <DialogDescription>
                {manage
                  ? "Pick where events come from."
                  : "An owner adds sites, servers and apps. You can import a file."}
              </DialogDescription>
            </DialogHeader>
            <Command label="Search sources" className="rounded-none border-t bg-card">
              <CommandInput placeholder="Search sources" value={search} onValueChange={setSearch} />
              <CommandList className="max-h-[min(60dvh,28rem)]">
                <CommandEmpty className="grid justify-items-center gap-3 px-6 py-8 text-center text-sm">
                  <p>
                    <span className="font-medium">{search.trim() || "That app"} isn&apos;t listed yet.</span>
                    <span className="mt-1 block text-muted-foreground">
                      If it can send webhooks, connect it that way. It finds who and how much by itself.
                    </span>
                  </p>
                  {manage && any && (
                    <Button size="sm" variant="outline" onClick={() => setPicked({ kind: "app", module: any })}>
                      Connect by webhook
                    </Button>
                  )}
                </CommandEmpty>
                <CommandGroup heading="Your own">
                  {manage &&
                    row(Globe, "Your website", "Visits, clicks, forms and orders", "website site shop store", () =>
                      setPicked({ kind: "browser" }),
                    )}
                  {manage &&
                    row(
                      Server,
                      "Your server",
                      "Orders, sign-ups and closed sales from your backend",
                      "server backend api",
                      () => setPicked({ kind: "server" }),
                    )}
                  {row(
                    FileSpreadsheet,
                    "A CSV file",
                    "Customers from a spreadsheet, once",
                    "csv file import spreadsheet",
                    () => navigate("../import", { relative: "path" }),
                  )}
                </CommandGroup>
                {manage && apps.length > 0 && (
                  <CommandGroup heading="Apps">
                    {apps.map((c) =>
                      row(
                        c.name,
                        c.title,
                        c.about ??
                          (c.kind === "pull"
                            ? "Read every five minutes"
                            : c.kind === "costs"
                              ? "What each campaign costs, hourly"
                              : "Sends as things happen"),
                        `${c.title} app ${c.name}`,
                        () => setPicked({ kind: "app", module: c }),
                        !!c.plugin,
                      ),
                    )}
                  </CommandGroup>
                )}
                {manage && any && signed && (
                  <CommandGroup heading="Anything else">
                    {row(
                      Webhook,
                      "Any app that sends webhooks",
                      "Zapier, Make, a form, a checkout. It finds who and how much by itself",
                      "webhook any other app custom zapier make n8n automation",
                      () => setPicked({ kind: "app", module: any }),
                    )}
                    {row(
                      Webhook,
                      "An app that signs its webhooks",
                      "Checked against its secret. You say which field is which",
                      "webhook signed secret custom",
                      () => setPicked({ kind: "app", module: signed }),
                    )}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </>
        ) : picked.kind === "app" ? (
          <AppForm module={picked.module} onBack={() => setPicked(undefined)} onDone={() => setOpen(false)} />
        ) : (
          <OwnForm kind={picked.kind} onBack={() => setPicked(undefined)} onDone={() => setOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

// A website takes events only from its own addresses. A server gets a secret, shown once on its page.
function OwnForm({ kind, onBack, onDone }: { kind: "browser" | "server"; onBack: () => void; onDone: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name") ?? "").trim();
    if (!NAME.test(name))
      return showError(new Error("A name is lowercase letters, digits, - and _, starting with a letter"));
    // shop.example reads as https://shop.example.
    const origins = String(f.get("origins") ?? "")
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((o) => (/^https?:\/\//.test(o) ? o : `https://${o}`));
    setBusy(true);
    try {
      const r = await call<{ source: { id: string; secret?: string } }>("POST", `${path}/sources`, {
        name,
        type: kind,
        ...(kind === "browser" && { origins }),
      });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      onDone();
      void navigate(`../sources/${r.source.id}`, {
        relative: "path",
        state: r.source.secret ? { secret: r.source.secret } : null,
      });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>{kind === "browser" ? "Add your website" : "Add your server"}</DialogTitle>
        <DialogDescription>
          {kind === "browser"
            ? "Next you get the tag for your site, and a check that it works."
            : "Next you get the keys your developer needs."}
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <TextField
          label="Name"
          name="name"
          required
          defaultValue={kind === "browser" ? "web" : "backend"}
          hint="Lowercase, as it shows in event lists."
        />
        {kind === "browser" && (
          <TextField
            label="Site address"
            name="origins"
            required
            placeholder="yoursite.com"
            hint="Events are taken only from here. Add a staging site after a comma."
          />
        )}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={busy}>
          {kind === "browser" ? "Add website" : "Add server"}
        </Button>
      </DialogFooter>
    </form>
  );
}
