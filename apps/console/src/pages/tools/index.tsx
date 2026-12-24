import { useQueryClient } from "@tanstack/react-query";
import { Search, Webhook } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { Bare } from "@/app/bare";
import { CopyButton } from "@/components/copy-button";
import { Logo } from "@/components/logo";
import { MakerBadge } from "@/components/maker-badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ApiFailure } from "@/lib/api";
import { useOverview } from "@/lib/overview";
import { usePlugins } from "@/lib/plugin-file";
import { CATEGORY, useCatalogue, useConnectors, useListed, useStopped } from "@/lib/tools";
import { cn } from "@/lib/utils";
import { Failed, useMe, useWorkspaces } from "@/lib/workspace";
import { AddYourOwn } from "@/pages/tools/add";
import { ToolSheet } from "@/pages/tools/sheet";
import { FOR, Port, type Tool, build, usedBy } from "@/pages/tools/tool";
import { lost } from "@/lib/missing";

const FILTERS: Record<string, string> = { ...CATEGORY, sources: "Sources" };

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
  const failed = lost(catalogue, connectors, workspaces);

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
            label="Copy request for an admin"
            text="Copy request"
          />
        )}
      </EmptyContent>
    </Empty>
  );
}
