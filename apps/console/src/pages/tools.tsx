import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { PackagePlus, Search, SquarePen, Upload, Webhook } from "lucide-react";
import { Bare } from "@/app/bare";
import { CopyButton } from "@/components/copy-button";
import { TextField } from "@/components/text-field";
import { Logo } from "@/components/logo";
import { MakerBadge } from "@/components/maker-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Permission } from "@olanva/plugin-kit/permissions";
import { AllowTool } from "@/components/allow-tool";
import {
  ApiFailure,
  type Connector,
  type InstalledPlugin,
  type Listed,
  type Module,
  type Overview,
  type StoppedTool,
  type Workspace,
} from "@/lib/api";
import { plural } from "@/lib/format";
import { useOverview } from "@/lib/overview";
import { addFile, addLink, openFile, openLink, usePlugins, type Opened } from "@/lib/plugin-file";
import { does } from "@/pages/destinations";
import { cn } from "@/lib/utils";
import { Failed, useMe, useWorkspaces } from "@/lib/workspace";
import { CATEGORY, useCatalogue, useListed, useStopped } from "./destinations";
import { useConnectors } from "./source";
import { ToolSheet } from "./tool-sheet";

export type Use = { ws: Workspace; to: string };
// One tool as people think of it, whether it takes events, gives them, or both.
export type Tool = {
  id: string;
  title: string;
  about: string;
  sends?: Module;
  brings?: Connector;
  categories: string[];
  // off: an admin turned it off. stopped: it can't run.
  state: "ready" | "stopped" | "off" | "missing";
  // The newer version that is out, for an admin.
  newer?: string;
  // The plugin it comes from. A built-in has none.
  package?: string;
  // Another tool here has the same title, so its package tells them apart (B359).
  twin?: boolean;
  listed?: Listed;
  uses: Use[];
};

const FILTERS: Record<string, string> = { ...CATEGORY, sources: "Sources" };
// What a kind of tool is for, said once over its tools.
const FOR: Record<string, string> = {
  ads: "Tell them who bought, so your ads find more buyers.",
  analytics: "Reports and funnels, from the same events.",
  messaging: "Audiences and events for your campaigns.",
  warehouse: "Every event, for your own queries.",
  sources: "Bring orders, people and closed sales in.",
};

function build(q: {
  modules: Module[];
  connectors: Connector[];
  listed: Listed[];
  stopped: StoppedTool[];
  plugins: InstalledPlugin[];
  overview: Overview[];
  workspaces: Workspace[];
}): Tool[] {
  const uses = (name: string, kind: "destinations" | "sources"): Use[] =>
    q.workspaces.flatMap((ws) => {
      const o = q.overview.find((x) => x.id === ws.id);
      const hits =
        kind === "destinations"
          ? o?.destinations.filter((d) => d.module === name).map((d) => d.name)
          : o?.sources.filter((s) => s.module === name).map((s) => s.id);
      return (hits ?? []).map((h) => ({ ws, to: `/w/${ws.id}/${kind}/${h}` }));
    });
  const tools = new Map<string, Tool>();
  // By maker as well as title, as anyone can call theirs what a built-in is called (B359).
  const key = (title: string, pkg: string | undefined) => `${pkg ?? ""} ${title}`;
  for (const m of q.modules)
    tools.set(key(m.title, m.plugin?.package), {
      id: m.name,
      title: m.title,
      about: m.plugin ? (m.plugin.description ?? "Added by an admin") : does(m),
      sends: m,
      categories: [m.category],
      state: "ready",
      uses: uses(m.name, "destinations"),
      ...(m.plugin && { package: m.plugin.package }),
    });
  for (const c of q.connectors) {
    const plugin = c.plugin;
    const both = tools.get(key(c.title, plugin?.package));
    // Some tools take events and give them, such as HubSpot.
    if (both) {
      Object.assign(both, {
        brings: c,
        about: "Events go out, records come in",
        categories: [...both.categories, "sources"],
        uses: [...both.uses, ...uses(c.name, "sources")],
      });
      continue;
    }
    tools.set(key(c.title, plugin?.package), {
      id: c.name,
      title: c.title,
      about:
        c.about ??
        (c.kind === "pull"
          ? "Brings its records in, every five minutes"
          : c.kind === "costs"
            ? "Brings in what your ads cost, to set against what they sold"
            : "Brings its events in, as they happen"),
      brings: c,
      categories: ["sources"],
      state: "ready",
      uses: uses(c.name, "sources"),
      ...(plugin && { package: plugin.package }),
    });
  }
  for (const s of q.stopped)
    tools.set(`stopped:${s.name}`, {
      id: s.name,
      title: s.title,
      about: s.off ? "Turned off" : s.kind === "source" ? "It brings nothing in" : "Its events wait for up to a day",
      categories: [s.kind === "source" ? "sources" : "other"],
      state: s.off ? "off" : "stopped",
      package: s.package,
      uses: uses(s.name, s.kind === "source" ? "sources" : "destinations"),
    });
  for (const l of q.listed)
    tools.set(`listed:${l.package}:${l.name}`, {
      id: l.name,
      title: l.title,
      about: l.description,
      categories: [l.kind === "source" ? "sources" : l.category],
      state: "missing",
      package: l.package,
      listed: l,
      uses: [],
    });
  const titles = [...tools.values()].map((t) => t.title);
  for (const t of tools.values()) {
    if (titles.indexOf(t.title) !== titles.lastIndexOf(t.title)) t.twin = true;
    const newer = q.plugins.find((p) => p.package === t.package)?.newer;
    if (newer) t.newer = newer.version;
  }
  return [...tools.values()].sort((a, b) => a.title.localeCompare(b.title));
}

// D37, B244: every tool in one place, whether it comes with Olanva or is a plugin.
export function Tools() {
  const me = useMe();
  const admin = me.data?.instanceAdmin ?? false;
  const qc = useQueryClient();
  const workspaces = useWorkspaces();
  const overview = useOverview();
  const catalogue = useCatalogue();
  const connectors = useConnectors();
  const listed = useListed();
  const stopped = useStopped();
  const plugins = usePlugins(admin);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  // The open tool is in the address, so a link can point at one and back closes it.
  const [params, setParams] = useSearchParams();

  // A plugin that finishes loading brings its tools with it.
  const loaded = plugins.data?.plugins.map((p) => `${p.package}@${p.version}:${p.status}`).join();
  useEffect(() => {
    if (loaded === undefined) return;
    void qc.invalidateQueries({ queryKey: ["catalogue"] });
    void qc.invalidateQueries({ queryKey: ["source-catalogue"] });
  }, [loaded, qc]);

  const tools = useMemo(
    () =>
      catalogue.data && connectors.data && listed.data && stopped.data && workspaces.data
        ? build({
            modules: catalogue.data,
            connectors: connectors.data,
            listed: listed.data,
            stopped: stopped.data,
            plugins: plugins.data?.plugins ?? [],
            overview: overview.data ?? [],
            workspaces: workspaces.data,
          })
        : undefined,
    [catalogue.data, connectors.data, listed.data, stopped.data, plugins.data, overview.data, workspaces.data],
  );

  const wanted = params.get("package");
  const open = tools?.find((t) => t.id === params.get("tool")) ?? tools?.find((t) => wanted && t.package === wanted);
  // One just added has no tool until it loads.
  const target = open
    ? { tool: open }
    : wanted && plugins.data?.plugins.some((p) => p.package === wanted)
      ? { package: wanted }
      : undefined;
  // Kept while the panel slides away.
  const last = useRef(target);
  if (target) last.current = target;

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  if (!me.data) return null;
  const failed = catalogue.error ?? connectors.error ?? workspaces.error;

  const text = search.trim().toLowerCase();
  const shown = (tools ?? []).filter(
    (t) =>
      (filter === "all" || t.categories.includes(filter)) &&
      (!text || `${t.title} ${t.about} ${t.package ?? ""}`.toLowerCase().includes(text)),
  );
  const groups: { title: string; lede?: string | undefined; tools: Tool[] }[] = [
    { title: "Needs a look", tools: shown.filter((t) => t.state === "stopped") },
    {
      title: "Updates",
      lede: "Nothing changes until you allow it.",
      tools: shown.filter((t) => t.newer && t.state !== "stopped"),
    },
    { title: "In use", tools: shown.filter((t) => t.state === "ready" && t.uses.length && !t.newer) },
    // The rest by the job they do.
    ...Object.entries(FILTERS).map(([k, title]) => ({
      title,
      lede: FOR[k],
      tools: shown.filter(
        (t) => t.state === "ready" && !t.uses.length && !t.newer && (filter === "all" ? t.categories[0] : filter) === k,
      ),
    })),
    { title: "Turned off", tools: shown.filter((t) => t.state === "off" && !t.newer) },
    { title: admin ? "Install to use" : "An admin can add these", tools: shown.filter((t) => t.state === "missing") },
  ];

  return (
    <Bare
      email={me.data.email}
      title="Tools"
      lede="Where your events can go, and the apps they can come from."
      action={admin && <AddYourOwn onPick={(pkg) => setParams({ package: pkg })} />}
    >
      {failed ? (
        <Failed
          error={failed}
          retry={() => void Promise.all([catalogue.refetch(), connectors.refetch(), workspaces.refetch()])}
        />
      ) : !tools ? null : (
        <>
          <div className="mb-8 flex flex-wrap items-center gap-3">
            <InputGroup className="basis-64 bg-card max-sm:basis-full sm:max-w-64">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                type="text"
                aria-label="Search tools"
                placeholder={`Search ${tools.length} tools`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </InputGroup>
            <ToggleGroup
              type="single"
              value={filter}
              onValueChange={(v) => setFilter(v || "all")}
              aria-label="Kind of tool"
              spacing={1}
              className="flex-wrap"
            >
              {Object.entries({ all: "All", ...FILTERS }).map(([k, label]) => (
                <ToggleGroupItem key={k} value={k} className="rounded-md px-3">
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          {groups.map((g) =>
            g.tools.length === 0 ? null : (
              <section key={g.title} aria-label={g.title} className="mb-10">
                <div className="mb-3 flex flex-wrap items-baseline gap-x-3">
                  <h2 className="text-lg font-semibold">{g.title}</h2>
                  {g.lede && <p className="text-sm text-muted-foreground">{g.lede}</p>}
                </div>
                <ul
                  className={cn(
                    "grid gap-3 sm:grid-cols-2 lg:grid-cols-3",
                    g.lede && "gap-2 max-sm:grid-cols-2 lg:grid-cols-4",
                  )}
                >
                  {g.tools.map((t) => (
                    <li key={`${t.state}:${t.id}`}>
                      <Tile tool={t} brief={!!g.lede} onOpen={() => setParams({ tool: t.id })} />
                    </li>
                  ))}
                </ul>
              </section>
            ),
          )}
          {shown.length === 0 && (
            <NoMatch search={search.trim()} admin={admin} onClear={() => (setSearch(""), setFilter("all"))} />
          )}
        </>
      )}
      <ToolSheet
        open={!!target}
        target={target ?? last.current}
        admin={admin}
        workspaces={workspaces.data ?? []}
        plugins={plugins.data?.plugins ?? []}
        everywhere={plugins.data?.workspaces ?? []}
        onClose={() => setParams({})}
      />
    </Bare>
  );
}

// A tool's port: wired when a workspace uses it, open when it is ready, dashed when it needs
// installing. Pointing at an open one brings the wire to it.
export function Port({ tool, className }: { tool: Pick<Tool, "state"> & { uses: unknown[] }; className?: string }) {
  const wired = tool.uses.length > 0 && tool.state !== "off";
  const fault = tool.state === "stopped";
  return (
    <span aria-hidden className={cn("flex w-9 shrink-0 items-center", className)}>
      <span
        className={cn(
          "h-0.5 flex-1 origin-left transition-transform duration-200 ease-out",
          fault ? "bg-fault" : "bg-flow",
          !wired && "scale-x-0",
          !wired && tool.state === "ready" && "[@media(hover:hover)]:group-hover:scale-x-100",
        )}
      />
      <span
        className={cn(
          "size-3 rounded-full border-2",
          fault
            ? "border-fault bg-card"
            : wired
              ? "border-flow bg-flow"
              : tool.state === "missing" || tool.state === "off"
                ? "border-dashed border-muted-foreground/60"
                : "border-muted-foreground/60",
        )}
      />
    </span>
  );
}

const usedBy = (uses: Use[]) => {
  const names = [...new Set(uses.map((u) => u.ws.name))];
  return names.length > 2 ? plural(names.length, "workspace") : names.join(" and ");
};

// brief: under a heading that already says what it is for.
function Tile({ tool, brief, onOpen }: { tool: Tool; brief: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "group flex h-full w-full gap-3 rounded-xl border bg-card pr-4 text-left outline-none transition-[border-color,transform] duration-150 ease-out hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.985]",
        brief ? "items-center py-3 max-sm:gap-2 max-sm:pr-2 max-sm:text-[0.9375rem]" : "items-start py-4",
        tool.state === "missing" && "border-dashed bg-transparent",
        tool.state === "stopped" && "border-fault/50",
      )}
    >
      <Port tool={tool} className={brief ? "max-sm:w-7" : "mt-1.5"} />
      <Logo
        name={tool.id}
        title={tool.title}
        icon={/webhook/.test(tool.id) ? Webhook : undefined}
        className={brief ? "size-8 max-sm:hidden" : "mt-0.5"}
      />
      <span className="min-w-0 flex-1">
        <span className={cn("block", brief ? "leading-snug font-medium" : "font-semibold")}>{tool.title}</span>
        {tool.package && (
          <span className="mt-1 mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <MakerBadge plugin />
            {tool.twin && <span className="min-w-0 truncate text-xs text-muted-foreground">{tool.package}</span>}
          </span>
        )}
        {tool.newer && <span className="mt-0.5 block text-sm text-muted-foreground">Version {tool.newer} is out</span>}
        {!brief && !tool.newer && (
          <span className="mt-0.5 line-clamp-2 block text-sm text-muted-foreground">
            {tool.state === "ready" && tool.uses.length ? `Used by ${usedBy(tool.uses)}` : tool.about}
          </span>
        )}
      </span>
    </button>
  );
}

// Nothing by that name still has a way in.
function NoMatch({ search, admin, onClear }: { search: string; admin: boolean; onClear: () => void }) {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>{search ? `No tool called ${search}` : "Nothing of this kind"}</EmptyTitle>
        <EmptyDescription>
          {admin
            ? "Make it yourself, with no code, if it takes events at a web address."
            : "If it takes a webhook, set up Webhook and shape each field to what it expects."}
          {search && !admin && " Or ask an admin to add it."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center">
        <Button variant="outline" onClick={onClear}>
          Show all tools
        </Button>
        {admin && (
          <Button asChild>
            <Link to="/tools/make">Make it</Link>
          </Button>
        )}
        {search && !admin && (
          <CopyButton
            value={`Could you add ${search} to Olanva? We'd like to send our events to it. Tools are added at ${location.origin}/tools`}
            label="Copy a request for an admin"
            text="Copy request"
          />
        )}
      </EmptyContent>
    </Empty>
  );
}

// A tool the index doesn't list, made here, or given as a file or a link to one (B284, B285).
function AddYourOwn({ onPick }: { onPick: (pkg: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [linking, setLinking] = useState(false);
  // What was opened: a file, or the link it is read from.
  const [from, setFrom] = useState<File | string>();
  const [seen, setSeen] = useState<Opened>();
  const [wrong, setWrong] = useState("");
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const show = (o: boolean) => {
    setOpen(o);
    if (o) (setLinking(false), setFrom(undefined), setSeen(undefined), setWrong(""));
  };
  async function look(f: File | string | undefined) {
    if (!f) return;
    setWrong("");
    setBusy(true);
    try {
      setSeen(await (typeof f === "string" ? openLink(f) : openFile(f)));
      setFrom(f);
    } catch (err) {
      setWrong(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  async function add(allow: Permission[]) {
    setBusy(true);
    try {
      await (typeof from === "string" ? addLink(from, seen!, allow) : addFile(from!, seen!, allow));
      await qc.invalidateQueries({ queryKey: ["plugins"] });
      setOpen(false);
      onPick(seen!.plugin.package);
    } catch (err) {
      setWrong(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={show}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <PackagePlus /> Add your own
        </Button>
      </DialogTrigger>
      <DialogContent>
        {seen ? (
          <AllowTool
            key={seen.plugin.integrity}
            seen={seen}
            busy={busy}
            wrong={wrong}
            onAllow={(allow) => void add(allow)}
            back={
              <Button variant="ghost" onClick={() => (setSeen(undefined), setWrong(""))}>
                {typeof from === "string" ? "Another link" : "Another file"}
              </Button>
            }
          />
        ) : linking ? (
          <form
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              void look(String(new FormData(e.currentTarget).get("link")).trim());
            }}
            className="grid gap-4"
          >
            <DialogHeader>
              <DialogTitle>Add from a link</DialogTitle>
              <DialogDescription>
                For a plugin its maker shares, such as on its GitHub releases page. You see what it does before it is
                added.
              </DialogDescription>
            </DialogHeader>
            <TextField
              label="Link to its file"
              name="link"
              type="url"
              placeholder="https://github.com/acme/plugin/releases/download/v1.0.0/plugin.tgz"
              hint="It ends in .tgz or .json."
              required
              maxLength={2000}
              autoFocus
            />
            {wrong && (
              <p role="alert" className="text-sm text-destructive">
                {wrong}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => (setLinking(false), setWrong(""))}>
                Back
              </Button>
              <Button type="submit" disabled={busy}>
                {busy && <Spinner />} See what it does
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Add your own tool</DialogTitle>
              <DialogDescription>For anything that isn&apos;t listed here.</DialogDescription>
            </DialogHeader>
            <Link
              to="/tools/make"
              className="group flex items-start gap-4 rounded-lg border bg-card p-4 outline-none transition-colors duration-150 hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <SquarePen className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                <span className="block font-semibold">Make one</span>
                <span className="block text-sm text-muted-foreground">
                  No code. Say where it takes events and pick what it gets, or paste the example from its docs.
                </span>
              </span>
            </Link>
            <label
              onDragOver={(e) => (e.preventDefault(), setOver(true))}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                void look(e.dataTransfer.files[0]);
              }}
              className={cn(
                "flex cursor-pointer items-start gap-4 rounded-lg border border-dashed p-4 transition-colors duration-150 hover:border-foreground/30 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50",
                over && "border-flow bg-flow-soft",
              )}
            >
              {busy ? (
                <Spinner className="mt-0.5 size-5 shrink-0" />
              ) : (
                <Upload className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span>
                <span className="block font-semibold">Use a file</span>
                <span className="block text-sm text-muted-foreground">
                  A tool someone shared with you, or a plugin a developer packed. Drop it here, or choose it.
                </span>
              </span>
              <input
                type="file"
                className="sr-only"
                accept=".json,.tgz,.gz,application/json,application/gzip"
                onChange={(e) => {
                  void look(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
            {wrong && (
              <p role="alert" className="text-sm text-destructive">
                {wrong}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              Or{" "}
              <button
                type="button"
                onClick={() => (setLinking(true), setWrong(""))}
                className="rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                add one from a link
              </button>
              .
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
