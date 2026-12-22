import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Navigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PackagePlus, Search } from "lucide-react";
import { Bare } from "@/app/bare";
import { CopyButton } from "@/components/copy-button";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ApiFailure, call, type Connector, type InstalledPlugin, type Listed, type Module, type Overview, type Tier, type Workspace } from "@/lib/api";
import { plural } from "@/lib/format";
import { useOverview } from "@/lib/overview";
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
  state: "ready" | "stopped" | "missing";
  // The plugin it comes from. A built-in has none.
  package?: string;
  tier: Tier | null;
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
  sources: "Bring orders, people and deals in.",
};

// What someone gets from sending events to a tool.
const takes = (m: Module) =>
  m.category === "ads"
    ? m.audience
      ? "Audiences for its ads to reach or leave out"
      : "Conversions, so its ads find more buyers"
    : m.category === "analytics"
      ? "Reports and funnels from your events"
      : m.category === "warehouse"
        ? "Every event, for your own queries"
        : m.category === "messaging"
          ? m.audience
            ? "Audiences and events for your campaigns"
            : "Messages when chosen events happen"
          : "Chosen events, to any web address";

export const usePlugins = (admin: boolean) =>
  useQuery({
    queryKey: ["plugins"],
    queryFn: () => call<{ plugins: InstalledPlugin[]; workspaces: { id: string; name: string }[] }>("GET", "/plugins"),
    enabled: admin,
    // B235: a change loads in seconds, so it looks again until nothing is loading.
    refetchInterval: (q) => (q.state.data?.plugins.some((p) => p.status === "loading") ? 1_500 : false),
  });

function build(q: { modules: Module[]; connectors: Connector[]; listed: Listed[]; stopped: { name: string; title: string; package: string }[]; plugins: InstalledPlugin[]; overview: Overview[]; workspaces: Workspace[] }): Tool[] {
  const uses = (name: string, kind: "destinations" | "sources"): Use[] =>
    q.workspaces.flatMap((ws) => {
      const o = q.overview.find((x) => x.id === ws.id);
      const hits = kind === "destinations" ? o?.destinations.filter((d) => d.module === name).map((d) => d.name) : o?.sources.filter((s) => s.module === name).map((s) => s.id);
      return (hits ?? []).map((h) => ({ ws, to: `/w/${ws.id}/${kind}/${h}` }));
    });
  const tools = new Map<string, Tool>();
  for (const m of q.modules) tools.set(m.title, { id: m.name, title: m.title, about: m.plugin?.description ?? takes(m), sends: m, categories: [m.category], state: "ready", tier: m.plugin ? m.plugin.tier : "built-in", uses: uses(m.name, "destinations"), ...(m.plugin && { package: m.plugin.package }) });
  for (const c of q.connectors) {
    const plugin = q.plugins.find((p) => p.modules.modules.some((m) => m.kind === "source" && m.name === c.name));
    const both = tools.get(c.title);
    // Some tools take events and give them, such as HubSpot.
    if (both && both.package === plugin?.package) {
      Object.assign(both, { brings: c, about: "Events go out, records come in", categories: [...both.categories, "sources"], uses: [...both.uses, ...uses(c.name, "sources")] });
      continue;
    }
    tools.set(`source:${c.title}`, { id: c.name, title: c.title, about: c.kind === "pull" ? "Brings its records in, every five minutes" : c.kind === "costs" ? "Brings in what your ads cost, to set against what they sold" : "Brings its events in, as they happen", brings: c, categories: ["sources"], state: "ready", tier: plugin ? plugin.tier : "built-in", uses: uses(c.name, "sources"), ...(plugin && { package: plugin.package }) });
  }
  for (const s of q.stopped) tools.set(`stopped:${s.name}`, { id: s.name, title: s.title, about: "Its events wait for up to a day", categories: ["other"], state: "stopped", package: s.package, tier: q.plugins.find((p) => p.package === s.package)?.tier ?? null, uses: uses(s.name, "destinations") });
  for (const l of q.listed) tools.set(`listed:${l.package}:${l.name}`, { id: l.name, title: l.title, about: l.description, categories: [l.kind === "source" ? "sources" : l.category], state: "missing", package: l.package, tier: l.tier, listed: l, uses: [] });
  return [...tools.values()].sort((a, b) => a.title.localeCompare(b.title));
}

// D37, B244: every tool in one place, whether it comes with Fluxwren or is a plugin.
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
        ? build({ modules: catalogue.data, connectors: connectors.data, listed: listed.data, stopped: stopped.data, plugins: plugins.data?.plugins ?? [], overview: overview.data ?? [], workspaces: workspaces.data })
        : undefined,
    [catalogue.data, connectors.data, listed.data, stopped.data, plugins.data, overview.data, workspaces.data],
  );

  const wanted = params.get("package");
  const open = tools?.find((t) => t.id === params.get("tool")) ?? tools?.find((t) => wanted && t.package === wanted);
  const target = open ? { tool: open } : wanted && tools ? { package: wanted, version: params.get("version") ?? "" } : undefined;
  // Kept while the panel slides away.
  const last = useRef(target);
  if (target) last.current = target;

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  if (!me.data) return null;
  const failed = catalogue.error ?? connectors.error ?? workspaces.error;

  const text = search.trim().toLowerCase();
  const shown = (tools ?? []).filter((t) => (filter === "all" || t.categories.includes(filter)) && (!text || `${t.title} ${t.about} ${t.package ?? ""}`.toLowerCase().includes(text)));
  const groups: { title: string; lede?: string | undefined; tools: Tool[] }[] = [
    { title: "Needs a look", tools: shown.filter((t) => t.state === "stopped") },
    { title: "In use", tools: shown.filter((t) => t.state === "ready" && t.uses.length) },
    // The rest by the job they do.
    ...Object.entries(FILTERS).map(([k, title]) => ({ title, lede: FOR[k], tools: shown.filter((t) => t.state === "ready" && !t.uses.length && (filter === "all" ? t.categories[0] : filter) === k) })),
    { title: admin ? "Install to use" : "An admin can add these", tools: shown.filter((t) => t.state === "missing") },
  ];

  return (
    <Bare email={me.data.email} title="Tools" lede="Where your events can go, and the apps they can come from." action={admin && <AddByName onPick={(pkg, version) => setParams({ package: pkg, ...(version && { version }) })} />}>
      {failed ? (
        <Failed error={failed} retry={() => void Promise.all([catalogue.refetch(), connectors.refetch(), workspaces.refetch()])} />
      ) : !tools ? null : (
        <>
          <div className="mb-8 flex flex-wrap items-center gap-3">
            <InputGroup className="basis-64 bg-card max-sm:basis-full sm:max-w-64">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput type="text" aria-label="Search tools" placeholder={`Search ${tools.length} tools`} value={search} onChange={(e) => setSearch(e.target.value)} />
            </InputGroup>
            <ToggleGroup type="single" value={filter} onValueChange={(v) => setFilter(v || "all")} aria-label="Kind of tool" spacing={1} className="flex-wrap">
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
                <ul className={cn("grid gap-3 sm:grid-cols-2 lg:grid-cols-3", g.lede && "gap-2 max-sm:grid-cols-2 lg:grid-cols-4")}>
                  {g.tools.map((t) => (
                    <li key={`${t.state}:${t.id}`}>
                      <Tile tool={t} brief={!!g.lede} onOpen={() => setParams({ tool: t.id })} />
                    </li>
                  ))}
                </ul>
              </section>
            ),
          )}
          {shown.length === 0 && <NoMatch search={search.trim()} admin={admin} onLookUp={(pkg) => setParams({ package: pkg })} onClear={() => (setSearch(""), setFilter("all"))} />}
        </>
      )}
      <ToolSheet open={!!target} target={target ?? last.current} admin={admin} workspaces={workspaces.data ?? []} plugins={plugins.data?.plugins ?? []} everywhere={plugins.data?.workspaces ?? []} onClose={() => setParams({})} />
    </Bare>
  );
}

// A tool's port: wired when a workspace uses it, open when it is ready, dashed when it needs
// installing. Pointing at an open one brings the wire to it.
export function Port({ tool, className }: { tool: Pick<Tool, "state"> & { uses: unknown[] }; className?: string }) {
  const wired = tool.uses.length > 0;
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
      <span className={cn("size-3 rounded-full border-2", fault ? "border-fault bg-card" : wired ? "border-flow bg-flow" : tool.state === "missing" ? "border-dashed border-muted-foreground/60" : "border-muted-foreground/60")} />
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
      <span className="min-w-0 flex-1">
        <span className={cn("block", brief ? "leading-snug font-medium" : "font-semibold")}>{tool.title}</span>
        {!brief && <span className="mt-0.5 line-clamp-2 block text-sm text-muted-foreground">{tool.state === "ready" && tool.uses.length ? `Used by ${usedBy(tool.uses)}` : tool.about}</span>}
      </span>
    </button>
  );
}

// Nothing by that name still has a way in.
function NoMatch({ search, admin, onLookUp, onClear }: { search: string; admin: boolean; onLookUp: (pkg: string) => void; onClear: () => void }) {
  const pkg = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(search);
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>{search ? `No tool called ${search}` : "Nothing of this kind"}</EmptyTitle>
        <EmptyDescription>
          If it takes a webhook, set up Webhook and shape each field to what it expects.
          {search && !admin && " Or ask an admin to add it."}
          {search && admin && pkg && " Or look for a plugin with that name on npm."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row flex-wrap justify-center">
        <Button variant="outline" onClick={onClear}>
          Show all tools
        </Button>
        {search && admin && pkg && <Button onClick={() => onLookUp(search)}>Look on npm</Button>}
        {search && !admin && <CopyButton value={`Could you add ${search} to Fluxwren? We'd like to send our events to it. Tools are added at ${location.origin}/tools`} label="Copy a request for an admin" text="Copy request" />}
      </EmptyContent>
    </Empty>
  );
}

// A plugin the index doesn't list, such as a team's own.
function AddByName({ onPick }: { onPick: (pkg: string, version: string) => void }) {
  const [open, setOpen] = useState(false);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setOpen(false);
    onPick(String(f.get("package")).trim(), String(f.get("version")).trim());
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <PackagePlus /> Add your own
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Add your own tool</DialogTitle>
            <DialogDescription>For a plugin your team or an agency made. You see what it does before it installs.</DialogDescription>
          </DialogHeader>
          <TextField label="npm package" name="package" placeholder="fluxwren-acme" required maxLength={214} autoFocus />
          <TextField label="Version" name="version" placeholder="Latest" maxLength={64} />
          <DialogFooter>
            <Button type="submit">See what it does</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
