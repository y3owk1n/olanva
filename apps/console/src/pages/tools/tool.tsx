import { does } from "@/components/tool-icon";
import type { Connector, InstalledPlugin, Listed, Module, Overview, StoppedTool, Workspace } from "@/lib/api";
import { plural } from "@/lib/format";
import { cn } from "@/lib/utils";

type Use = { ws: Workspace; to: string };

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

// What a kind of tool is for, said once over its tools.
export const FOR: Record<string, string> = {
  ads: "Tell them who bought, so your ads find more buyers.",
  analytics: "Reports and funnels, from the same events.",
  messaging: "Audiences and events for your campaigns.",
  warehouse: "Every event, for your own queries.",
  sources: "Bring orders, people and closed sales in.",
};

export function build(q: {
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

export const usedBy = (uses: Use[]) => {
  const names = [...new Set(uses.map((u) => u.ws.name))];
  return names.length > 2 ? plural(names.length, "workspace") : names.join(" and ");
};
