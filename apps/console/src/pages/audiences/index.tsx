import { useQuery } from "@tanstack/react-query";
import { MoreHorizontal, Plus, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PageHeader } from "@/app/shell";
import { SyncLine } from "@/components/sync-line";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type AudienceStatus, type Config, get } from "@/lib/api";
import { useAsked } from "@/lib/asked";
import { ago, count } from "@/lib/format";
import { useMoney } from "@/lib/money";
import { ruleInWords } from "@/lib/rule-words";
import { Skeleton } from "@/components/ui/skeleton";
import { useCatalogue } from "@/lib/tools";
import { Failed, FailedPart, can, useDraft, useWorkspace } from "@/lib/workspace";
import { Builder } from "@/pages/audiences/builder";
import { Ideas, type Seed, rule } from "@/pages/audiences/ideas";
import { toLines } from "@/pages/audiences/lines";
import { Members } from "@/pages/audiences/members";
import { Properties } from "@/pages/audiences/properties";
import { TraitQueries } from "@/pages/audiences/trait-queries";
import { lost } from "@/lib/missing";

export function AudiencesPage() {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const status = useQuery({
    queryKey: ["audiences", path],
    queryFn: () => get<{ audiences: AudienceStatus[] }>(`${path}/audiences`).then((r) => r.audiences),
    refetchInterval: 30_000,
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [building, setBuilding] = useAsked("new");
  // Journeys sends people here with the rule for those who left (B248).
  const [params, setParams] = useSearchParams();
  const [seed, setSeed] = useState<Seed>();
  const did = params.get("did");
  useEffect(() => {
    if (!did) return;
    setSeed(rule(params.get("name") ?? "", did, params.get("not") ?? "", params.get("days") ?? "30"));
    setEditing(null);
    setBuilding(true);
    setParams({}, { replace: true });
  }, [did, params, setBuilding, setParams]);
  const edit = can(ws, "edit");
  const reports = useMoney().data?.currency ?? null;
  if (lost(draft)) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (!draft.data) return null;
  const { config } = draft.data;
  const audiences = config.audiences ?? {};
  const modules = new Map((catalogue.data ?? []).map((m) => [m.name, m]));
  const targets = Object.entries(config.destinations)
    .filter(([, d]) => modules.get(d.module)?.audience)
    .map(([k]) => k);
  const names = Object.fromEntries(Object.entries(audiences).map(([k, a]) => [k, a.name]));
  const change = (fn: (c: Config) => void) =>
    draft.save.mutate((c) => {
      fn(c);
      return c;
    });

  const sorted = Object.entries(audiences).sort(([, a], [, b]) => a.name.localeCompare(b.name));
  const open = (key: string | null) => {
    setSeed(undefined);
    setEditing(key);
    setBuilding(true);
  };

  return (
    <>
      <PageHeader title="Audiences" lede="People who match a rule, kept up to date and synced to your ad accounts.">
        {edit && (
          <Button onClick={() => open(null)}>
            <Plus /> New audience
          </Button>
        )}
      </PageHeader>
      <Tabs defaultValue="audiences">
        <TabsList className="mb-4">
          <TabsTrigger value="audiences">Audiences</TabsTrigger>
          <TabsTrigger value="properties">Filter properties</TabsTrigger>
          <TabsTrigger value="traits">Warehouse traits</TabsTrigger>
        </TabsList>
        <TabsContent value="audiences">
          {sorted.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Users />
                </EmptyMedia>
                <EmptyTitle>No audiences yet</EmptyTitle>
                <EmptyDescription>
                  Group people by what they did or who they are, then sync them to your ad accounts.
                </EmptyDescription>
              </EmptyHeader>
              {edit && (
                <EmptyContent>
                  <Button onClick={() => open(null)}>
                    <Plus /> New audience
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          ) : (
            <>
              {sorted.every(([, a]) => a.destinations.length === 0) && (
                <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-card px-5 py-4">
                  <p className="min-w-0 flex-1 basis-72">
                    <span className="font-semibold">No tool gets these yet.</span>{" "}
                    {targets.length
                      ? "Edit one and pick where to send it."
                      : "Add an ad or email tool, and it keeps the same list, up to date by itself."}
                  </p>
                  {!targets.length && edit && (
                    <Button asChild variant="outline">
                      <Link to="../destinations?do=add" relative="path">
                        Add a tool
                      </Link>
                    </Button>
                  )}
                </div>
              )}
              <ItemGroup aria-label="Audiences" className="rounded-xl border bg-card">
                {sorted.map(([key, a], i) => {
                  const live = status.data?.find((s) => s.key === key);
                  return (
                    <div role="listitem" key={key}>
                      {i > 0 && <ItemSeparator />}
                      <Item className="rounded-none max-sm:flex-wrap">
                        <ItemContent className="min-w-0 max-sm:basis-full">
                          <ItemTitle className="text-base">{a.name}</ItemTitle>
                          <ItemDescription className="line-clamp-none text-foreground/80">
                            {ruleInWords(a.rule, names, reports)}
                          </ItemDescription>
                          {live && live.destinations.length > 0 && (
                            <ul className="mt-1 grid gap-1">
                              {live.destinations.map((d) => (
                                <li key={d.destination}>
                                  <SyncLine name={d.destination} d={d} />
                                </li>
                              ))}
                            </ul>
                          )}
                        </ItemContent>
                        <ItemActions className="items-start gap-4 max-sm:w-full max-sm:justify-between">
                          <div className="text-right max-sm:text-left">
                            {live && !live.lastError && live.size !== null ? (
                              <Members audience={key} name={a.name}>
                                <button
                                  type="button"
                                  className="group rounded-md px-1 text-right outline-none max-sm:-ml-1 max-sm:text-left focus-visible:ring-2 focus-visible:ring-ring"
                                  aria-label={`${count(live.size)} ${live.size === 1 ? "member" : "members"}, ${ago(live.evaluatedAt)}. See who is in ${a.name}`}
                                >
                                  <p className="font-display text-2xl leading-none font-semibold underline-offset-4 group-hover:underline">
                                    {count(live.size)}
                                  </p>
                                  <p className="mt-1 text-xs text-muted-foreground">
                                    {live.size === 1 ? "member" : "members"}, {ago(live.evaluatedAt)}
                                  </p>
                                </button>
                              </Members>
                            ) : status.isPending ? (
                              <Skeleton className="h-8 w-20" />
                            ) : !status.data ? (
                              <FailedPart error={status.error}>Couldn&apos;t be counted just now</FailedPart>
                            ) : (
                              <p className={`text-sm ${live?.lastError ? "text-fault" : "text-muted-foreground"}`}>
                                {!live
                                  ? "Not published yet."
                                  : live.lastError
                                    ? live.lastError
                                    : "Counting its members."}
                              </p>
                            )}
                          </div>
                          {edit && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" aria-label={`Actions for ${a.name}`}>
                                  <MoreHorizontal />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {toLines(a.rule) && (
                                  <DropdownMenuItem onSelect={() => open(key)}>Edit</DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                  variant="destructive"
                                  onSelect={() => change((c) => void delete c.audiences![key])}
                                >
                                  Remove
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </ItemActions>
                      </Item>
                    </div>
                  );
                })}
              </ItemGroup>
            </>
          )}
          {edit && (
            <Ideas
              taken={sorted.map(([, a]) => a.name)}
              onPick={(s) => {
                setSeed(s);
                setEditing(null);
                setBuilding(true);
              }}
            />
          )}
        </TabsContent>
        <TabsContent value="properties">
          <Properties config={config} edit={edit} change={change} />
        </TabsContent>
        <TabsContent value="traits">
          <TraitQueries
            config={config}
            edit={edit}
            change={change}
            warehouses={Object.entries(config.destinations)
              .filter(([, d]) => modules.get(d.module)?.queries)
              .map(([k]) => k)}
          />
        </TabsContent>
      </Tabs>

      {edit && (
        <Sheet open={building} onOpenChange={setBuilding}>
          <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
            <SheetHeader>
              <SheetTitle>{editing ? `Change ${audiences[editing]?.name}` : "New audience"}</SheetTitle>
              <SheetDescription>Say who, and see how many as you go.</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-6">
              <Builder
                key={`${editing ?? "new"}-${String(building)}`}
                config={config}
                editing={editing}
                seed={seed}
                targets={targets}
                done={() => setBuilding(false)}
                save={(key, a) =>
                  change((c) => {
                    c.audiences = { ...(c.audiences ?? {}), [key]: a };
                  })
                }
              />
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}
