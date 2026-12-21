import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Globe, Plug, Server, type LucideIcon } from "lucide-react";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { get, type Health, type Source } from "@/lib/api";
import { count, deliveries } from "@/lib/format";
import { useDraft, useWorkspace } from "@/lib/workspace";
import { KindIcon, useCatalogue } from "@/pages/destinations";

const ROW = 64;
const SOURCE_ICON: Record<Source["type"], LucideIcon> = { browser: Globe, server: Server, connector: Plug };
const SOURCE_KIND: Record<Source["type"], string> = { browser: "Website", server: "Server", connector: "Connected app" };

type Route = { name: string; title: string; state: "ok" | "failing" | "draft" | "idle"; sent: number; failed: number };

// Sources into one stream that fans out to each destination, with the last 24 hours on each line.
export function RouteMap() {
  const { path } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const health = useQuery({ queryKey: ["health", path], queryFn: () => get<Health>(`${path}/health`), refetchInterval: 30_000 });
  const sources = useQuery({ queryKey: ["sources", path], queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources) });
  if (!draft.data || !health.data || !sources.data) return null;

  const modules = new Map((catalogue.data ?? []).map((m) => [m.name, m]));
  const added = new Set(draft.data.changes.filter((c) => c.change === "added").map((c) => c.item));
  const routes: Route[] = Object.entries(draft.data.config.destinations)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, d]) => {
      const { sent, failed } = deliveries(health.data.windows["24h"][name]?.paths);
      const state = added.has(`destinations.${name}`) ? "draft" : !d.enabled || sent + failed === 0 ? "idle" : failed ? "failing" : "ok";
      return { name, title: modules.get(d.module)?.title ?? d.module, state, sent, failed };
    });
  const traffic = health.data.traffic["24h"];
  const most = Math.max(1, ...routes.map((r) => r.sent + r.failed));
  const height = Math.max(sources.data.length, routes.length, 1) * ROW;

  return (
    <section aria-labelledby="routes" className="rounded-xl border bg-card p-5 md:p-6">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="routes" className="text-xl font-semibold">
          Last 24 hours
        </h2>
        <Link to="health" className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          Delivery details
        </Link>
      </div>
      <div className="grid items-center gap-y-3 md:grid-cols-[minmax(0,14rem)_minmax(3rem,1fr)_auto_minmax(4rem,1.2fr)_minmax(0,16rem)]">
        <ul aria-label="Sources" className="grid">
          {sources.data.map((s) => {
            const Icon = SOURCE_ICON[s.type];
            return (
              <li key={s.id} className="flex items-center gap-3 md:h-16 md:flex-row-reverse md:text-right">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">{SOURCE_KIND[s.type]}</span>
                </span>
              </li>
            );
          })}
        </ul>
        <Lines side="in" from={sources.data.length} height={height} />
        <div className="rounded-xl bg-primary px-5 py-4 text-primary-foreground md:min-w-40">
          <p className="text-3xl font-semibold tabular-nums tracking-tight">{count(traffic.events)}</p>
          <p className="text-sm opacity-75">events from {count(traffic.visitors)} visitors</p>
        </div>
        <Lines side="out" from={routes.length} height={height} routes={routes} most={most} />
        <ul aria-label="Destinations" className="grid">
          {routes.map((r) => (
            <li key={r.name}>
              <Item asChild size="sm" className="-mx-2 flex-nowrap px-2 md:h-16">
                <Link to={`destinations/${r.name}`}>
                  <KindIcon module={modules.get(draft.data.config.destinations[r.name]!.module)} className="size-8" />
                  <ItemContent className="min-w-0 gap-0">
                    <ItemTitle className="text-base">{r.title}</ItemTitle>
                    <ItemDescription className={`text-xs tabular-nums ${r.state === "failing" ? "text-fault" : r.state === "draft" ? "text-draft" : ""}`}>
                      {r.state === "draft" ? "Starts when published" : r.state === "idle" ? "Nothing sent" : r.failed ? `${count(r.failed)} failed, ${count(r.sent)} sent` : `${count(r.sent)} sent`}
                    </ItemDescription>
                  </ItemContent>
                </Link>
              </Item>
            </li>
          ))}
          {routes.length === 0 && <li className="text-sm text-muted-foreground">No destinations yet. <Link to="destinations" className="underline underline-offset-4">Add one</Link></li>}
        </ul>
      </div>
    </section>
  );
}

const STROKE = { ok: "var(--flow)", failing: "var(--fault)", draft: "var(--draft)", idle: "var(--border)" };

// Curves from each row to the middle. Stretched to the column, so strokes do not scale.
function Lines({ side, from, height, routes, most = 1 }: { side: "in" | "out"; from: number; height: number; routes?: Route[]; most?: number }) {
  const top = (height - from * ROW) / 2;
  const mid = height / 2;
  return (
    <svg aria-hidden viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="hidden w-full md:block" style={{ height }}>
      {Array.from({ length: from }, (_, i) => {
        const y = top + i * ROW + ROW / 2;
        const r = routes?.[i];
        const d = side === "in" ? `M0 ${y} C60 ${y} 40 ${mid} 100 ${mid}` : `M0 ${mid} C60 ${mid} 40 ${y} 100 ${y}`;
        const width = r && (r.state === "ok" || r.state === "failing") ? 1.5 + 3.5 * Math.sqrt((r.sent + r.failed) / most) : 1.5;
        return (
          <path
            key={i}
            d={d}
            fill="none"
            stroke={r ? STROKE[r.state] : "var(--foreground)"}
            strokeOpacity={r ? 1 : 0.35}
            strokeWidth={width}
            strokeDasharray={r?.state === "draft" ? "5 5" : undefined}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
    </svg>
  );
}
