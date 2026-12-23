import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { get, type Health, type Source } from "@/lib/api";
import { count, deliveries, sourceName } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useDraft, useWorkspace } from "@/lib/workspace";
import { KindIcon } from "@/components/tool-icon";
import { useCatalogue } from "@/lib/tools";
import { SourceLogo } from "@/components/source-logo";

const ROW = 64;
const SOURCE_KIND: Record<Source["type"], string> = {
  browser: "Website",
  server: "Server",
  connector: "Connected app",
};

type Route = {
  name: string;
  title: string;
  state: "ok" | "failing" | "draft" | "idle";
  sent: number;
  failed: number;
  lit: boolean;
};

// What the draft bar just published, so the map can light those routes.
type JustPublished = { items: string[]; at: number };

// Sources into one stream that fans out to each destination, with the last 24 hours on each line.
export function RouteMap() {
  const { path } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const health = useQuery({
    queryKey: ["health", path],
    queryFn: () => get<Health>(`${path}/health`),
    refetchInterval: 30_000,
  });
  const sources = useQuery({
    queryKey: ["sources", path],
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
  });
  const published = useQuery<JustPublished | null>({
    queryKey: ["published", path],
    queryFn: () => null,
    enabled: false,
    staleTime: Infinity,
  });
  if (!draft.data || !health.data || !sources.data) return null;

  const modules = new Map((catalogue.data ?? []).map((m) => [m.name, m]));
  const added = new Set(draft.data.changes.filter((c) => c.change === "added").map((c) => c.item));
  const lit = new Set(published.data && Date.now() - published.data.at < 8000 ? published.data.items : []);
  const routes: Route[] = Object.entries(draft.data.config.destinations)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, d]) => {
      const { sent, failed } = deliveries(health.data.windows["24h"][name]?.paths);
      const state = added.has(`destinations.${name}`)
        ? "draft"
        : !d.enabled || sent + failed === 0
          ? "idle"
          : failed
            ? "failing"
            : "ok";
      return {
        name,
        title: modules.get(d.module)?.title ?? d.module,
        state,
        sent,
        failed,
        lit: lit.has(`destinations.${name}`),
      };
    });
  // Ad costs are read, and send no events. A file shows only on the day it came in.
  const feeds = sources.data.filter((s) => !s.cost && (s.module !== "csv" || s.lastDay > 0));
  const traffic = health.data.traffic["24h"];
  const most = Math.max(1, ...routes.map((r) => r.sent + r.failed));
  const height = Math.max(feeds.length, routes.length, 1) * ROW;

  return (
    <section aria-labelledby="routes" className="rounded-xl border bg-card p-5 md:p-6">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="routes" className="text-xl font-semibold">
          Last 24 hours
        </h2>
        <Link
          to="health"
          className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          How it went
        </Link>
      </div>
      <div className="grid items-center gap-y-3 md:grid-cols-[minmax(0,14rem)_minmax(3rem,1fr)_auto_minmax(4rem,1.2fr)_minmax(0,16rem)]">
        <ul aria-label="Sources" className="grid">
          {feeds.map((s) => {
            return (
              <li key={s.id} className="flex items-center gap-3 md:h-16 md:flex-row-reverse md:text-right">
                <SourceLogo s={s} className="size-7" />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{sourceName(s.name)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {s.module === "csv" ? "Uploaded" : SOURCE_KIND[s.type]}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
        <Lines side="in" from={feeds.length} height={height} moving={traffic.events > 0} />
        <div className="rounded-xl bg-panel px-5 py-4 text-panel-foreground md:min-w-40">
          <p className="font-display text-3xl font-semibold tracking-tight">{count(traffic.events)}</p>
          <p className="text-sm opacity-75">
            {traffic.visitors
              ? `events from ${count(traffic.visitors)} ${traffic.visitors === 1 ? "visitor" : "visitors"}`
              : traffic.events === 1
                ? "event"
                : "events"}
          </p>
        </div>
        <Lines side="out" from={routes.length} height={height} routes={routes} most={most} />
        <ul aria-label="Destinations" className="grid">
          {routes.map((r) => (
            <li key={r.name}>
              <Item asChild size="sm" className={cn("-mx-2 flex-nowrap px-2 md:h-16", r.lit && "animate-flash")}>
                <Link to={`destinations/${r.name}`}>
                  <KindIcon module={modules.get(draft.data.config.destinations[r.name]!.module)} className="size-8" />
                  <ItemContent className="min-w-0 gap-0">
                    <ItemTitle className="text-base">{r.title}</ItemTitle>
                    <ItemDescription
                      className={`text-xs ${r.state === "failing" ? "text-fault" : r.state === "draft" ? "text-draft" : ""}`}
                    >
                      {r.state === "draft"
                        ? "Starts when published"
                        : r.state === "idle"
                          ? "Nothing sent"
                          : r.failed
                            ? `${count(r.failed)} failed, ${count(r.sent)} sent`
                            : `${count(r.sent)} sent`}
                    </ItemDescription>
                  </ItemContent>
                </Link>
              </Item>
            </li>
          ))}
          {routes.length === 0 && (
            <li className="text-sm text-muted-foreground">
              No destinations yet.{" "}
              <Link to="destinations" className="underline underline-offset-4">
                Add one
              </Link>
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

const STROKE = { ok: "var(--flow)", failing: "var(--fault)", draft: "var(--draft)", idle: "var(--border)" };

// Curves from each row to the middle, drawn at the column's real width so dots stay round.
// Dots move along lines that carried events, faster for more. A failing line pulses once.
function Lines({
  side,
  from,
  height,
  routes,
  most = 1,
  moving = false,
}: {
  side: "in" | "out";
  from: number;
  height: number;
  routes?: Route[];
  most?: number;
  moving?: boolean;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [w, setW] = useState(100);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(1, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const top = (height - from * ROW) / 2;
  const mid = height / 2;
  return (
    <svg
      ref={ref}
      aria-hidden
      viewBox={`0 0 ${w} ${height}`}
      className="hidden w-full overflow-visible md:block"
      style={{ height }}
    >
      {Array.from({ length: from }, (_, i) => {
        const y = top + i * ROW + ROW / 2;
        const r = routes?.[i];
        const d =
          side === "in"
            ? `M0 ${y} C${w * 0.6} ${y} ${w * 0.4} ${mid} ${w} ${mid}`
            : `M0 ${mid} C${w * 0.6} ${mid} ${w * 0.4} ${y} ${w} ${y}`;
        const share = r ? Math.sqrt((r.sent + r.failed) / most) : 1;
        const live = r ? r.state === "ok" || r.state === "failing" : moving;
        const width = r && live ? 1.5 + 3.5 * share : 1.5;
        const stroke = r ? STROKE[r.state] : "var(--foreground)";
        return (
          <g key={i}>
            <path
              d={d}
              fill="none"
              stroke={stroke}
              strokeOpacity={r ? (live ? 0.45 : 1) : 0.3}
              strokeWidth={width}
              strokeDasharray={r?.state === "draft" ? "5 5" : undefined}
              strokeLinecap="round"
            />
            {live && (
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeOpacity={r ? 1 : 0.55}
                strokeWidth={width + 1.5}
                strokeDasharray="0 24"
                strokeLinecap="round"
                style={{ animation: `flow ${(2.4 - 1.2 * share).toFixed(2)}s linear infinite` }}
              />
            )}
            {(r?.lit || r?.state === "failing") && (
              <path
                d={d}
                fill="none"
                stroke={r.lit ? "var(--flow)" : stroke}
                strokeOpacity={0.35}
                strokeWidth={width + 8}
                strokeLinecap="round"
                className="animate-glow"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
