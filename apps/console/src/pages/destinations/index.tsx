import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Send } from "lucide-react";
import { Link } from "react-router";
import { PageHeader } from "@/app/shell";
import { KindIcon, does } from "@/components/tool-icon";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Week } from "@/components/week";
import { type Health, get } from "@/lib/api";
import { count, deliveries } from "@/lib/format";
import { useCatalogue, useStopped } from "@/lib/tools";
import { Failed, FailedPart, can, useDraft, useWorkspace } from "@/lib/workspace";
import { AddDestination } from "@/pages/destinations/add";
import { lost } from "@/lib/missing";

export function Destinations() {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const health = useQuery({
    queryKey: ["health", path],
    queryFn: () =>
      get<Health>(`${path}/health?tz=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`),
    refetchInterval: 30_000,
  });
  const modules = new Map((catalogue.data ?? []).map((m) => [m.name, m]));
  const stopped = new Map(
    (useStopped().data ?? []).filter((m) => m.kind === "destination").map((m) => [m.name, m.title]),
  );
  const pending = new Map((draft.data?.changes ?? []).map((c) => [c.item, c.change]));
  const entries = Object.entries(draft.data?.config.destinations ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const removed = [...pending]
    .filter(([i, c]) => i.startsWith("destinations.") && c === "removed")
    .map(([i]) => i.slice("destinations.".length));
  // The key only helps when two destinations share a tool.
  const shared = new Set(entries.map(([, d]) => d.module).filter((m, i, all) => all.indexOf(m) !== i));
  const error = lost(draft, catalogue);
  if (error) return <Failed error={error} retry={() => void Promise.all([draft.refetch(), catalogue.refetch()])} />;

  return (
    <>
      <PageHeader title="Destinations" lede="The tools your events go to.">
        {can(ws, "edit") && entries.length > 0 && <AddDestination />}
      </PageHeader>
      {!draft.data || !catalogue.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : entries.length === 0 && removed.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Send />
            </EmptyMedia>
            <EmptyTitle>No destinations yet</EmptyTitle>
            <EmptyDescription>Add one, publish, and events start flowing. No site change needed.</EmptyDescription>
          </EmptyHeader>
          {can(ws, "edit") && (
            <EmptyContent>
              <AddDestination />
            </EmptyContent>
          )}
        </Empty>
      ) : (
        <ItemGroup aria-label="Destinations" className="rounded-xl border bg-card">
          {entries.map(([name, d], i) => {
            const m = modules.get(d.module);
            const change = pending.get(`destinations.${name}`);
            const { sent, failed } = deliveries(health.data?.windows["24h"][name]?.paths);
            const quiet = m?.category === "warehouse" || (m?.audience && !m.events);
            return (
              <div role="listitem" key={name}>
                {i > 0 && <ItemSeparator />}
                <Item asChild className="rounded-none flex-nowrap max-sm:flex-wrap">
                  <Link to={name}>
                    <KindIcon module={m} />
                    <ItemContent className="min-w-0 gap-0.5">
                      <ItemTitle className="text-base">
                        {m?.title ?? stopped.get(d.module) ?? d.module}
                        {shared.has(d.module) && (
                          <span className="text-sm font-normal text-muted-foreground">{name}</span>
                        )}
                      </ItemTitle>
                      <ItemDescription className="truncate">
                        {m ? does(m) : stopped.has(d.module) ? "Its events wait for up to a day" : "Tool not installed"}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="gap-4 max-sm:basis-full max-sm:pl-13">
                      {health.data?.days[name] && <Week days={health.data.days[name]} small />}
                      {draft.data?.unfinished[`destinations.${name}`] ? (
                        <Badge variant="secondary">Finish setting up</Badge>
                      ) : (
                        change && (
                          <Badge className="bg-draft/10 text-draft">
                            {change === "added" ? "Not published yet" : "Unpublished changes"}
                          </Badge>
                        )
                      )}
                      {!d.enabled ? (
                        <span className="text-muted-foreground">Off</span>
                      ) : stopped.has(d.module) ? (
                        <Badge variant="destructive">Stopped</Badge>
                      ) : change === "added" || quiet ? null : lost(health) ? (
                        <FailedPart error={health.error}>Couldn&apos;t be counted just now</FailedPart>
                      ) : !health.data ? (
                        <Skeleton className="h-5 w-40" />
                      ) : sent + failed === 0 ? (
                        <span className="text-muted-foreground">None sent in the last day</span>
                      ) : (
                        <span className="flex items-center gap-1.5">
                          <span className={`size-2 rounded-full ${failed ? "bg-fault" : "bg-flow"}`} />
                          {failed ? `${count(failed)} failed of ${count(sent + failed)}` : `${count(sent)} sent`}
                          <span className="text-muted-foreground">in the last day</span>
                        </span>
                      )}
                      <ChevronRight className="size-4 text-muted-foreground max-sm:hidden" />
                    </ItemActions>
                  </Link>
                </Item>
              </div>
            );
          })}
          {removed.map((name) => (
            <div role="listitem" key={name}>
              <ItemSeparator />
              <Item className="rounded-none text-muted-foreground">
                <ItemContent>
                  <ItemTitle className="line-through">{name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Badge className="bg-draft/10 text-draft">Removed in the draft</Badge>
                </ItemActions>
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
    </>
  );
}
