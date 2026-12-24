import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Globe } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { PageHeader } from "@/app/shell";
import { Activity } from "@/components/activity";
import { Reveal } from "@/components/reveal";
import { SourceLogo } from "@/components/source-logo";
import { Button } from "@/components/ui/button";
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
import { type Connector, type RemovedSource, type Source, call, get } from "@/lib/api";
import { ago, sourceName } from "@/lib/format";
import { useSources } from "@/lib/sources";
import { useConnectors } from "@/lib/tools";
import { Failed, can, showError, useWorkspace } from "@/lib/workspace";
import { AddSource } from "@/pages/sources/add";
import { lost } from "@/lib/missing";

const host = (o: string) => o.replace(/^https?:\/\//, "");

// What a source is, in a few words.
function sourceKind(s: Source, connectors: Connector[] | undefined): string {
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
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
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
