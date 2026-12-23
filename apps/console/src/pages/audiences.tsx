import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ShowMore } from "@/components/show-more";
import { Link, useSearchParams } from "react-router";
import { Spinner } from "@/components/ui/spinner";
import { ChevronRight, Database, MoreHorizontal, Plus, Trash2, Users } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { EventPicker, useEventNames } from "@/components/event-picker";
import { TraitPicker, useTraits } from "@/components/trait-picker";
import {
  call,
  get,
  type Audience,
  type AudienceMembers,
  type AudienceRule,
  type AudienceStatus,
  type Config,
  type TraitOp,
  type TraitQueryRun,
} from "@/lib/api";
import { ago, count, plural } from "@/lib/format";
import { CurrencyPicker } from "@/components/currency-picker";
import { useMoney } from "@/lib/money";
import { ruleInWords, traitValue } from "@/lib/rule-words";
import { cn } from "@/lib/utils";
import { useAsked } from "@/lib/asked";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";
import { SyncLine, useCatalogue } from "./destinations";
import { Face } from "@/components/face";

const KEY = /^[a-z][a-z0-9_-]{0,62}$/;
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 63);

const MEASURES = {
  once: "at least once",
  atLeast: "at least",
  atMost: "at most",
  valueOver: "with a total value over",
} as const;
const TRAIT_OPS: Record<TraitOp, string> = {
  equals: "is",
  in: "is one of",
  contains: "contains",
  exists: "is set",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  before: "is before the date",
  after: "is after the date",
  withinDays: "is within the last days",
  olderThanDays: "is more days ago than",
};

// One line of the builder. A rule of lines, all or any of them, each of which may be negated.
type Line =
  | {
      kind: "event";
      not: boolean;
      event: string;
      measure: keyof typeof MEASURES;
      n: string;
      currency?: string;
      days: string;
      prop: string;
      value: string;
    }
  | { kind: "trait"; not: boolean; trait: string; op: TraitOp; value: string }
  | { kind: "audience"; not: boolean; audience: string };

const blankEvent = {
  kind: "event",
  not: false,
  event: "",
  measure: "once",
  n: "1",
  days: "30",
  prop: "",
  value: "",
} satisfies Line;
const blank = (kind: Line["kind"]): Line =>
  kind === "event"
    ? blankEvent
    : kind === "trait"
      ? { kind, not: false, trait: "", op: "equals", value: "" }
      : { kind, not: false, audience: "" };

function leaf(l: Line): AudienceRule {
  if (l.kind === "audience") return { audience: l.audience };
  if (l.kind === "trait") {
    const v = l.value.trim();
    if (l.op === "exists") return { trait: l.trait, op: l.op };
    if (l.op === "withinDays" || l.op === "olderThanDays") return { trait: l.trait, op: l.op, days: Number(v) };
    if (["gt", "gte", "lt", "lte"].includes(l.op)) return { trait: l.trait, op: l.op, value: Number(v) };
    if (l.op === "in")
      return {
        trait: l.trait,
        op: l.op,
        value: v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      };
    return { trait: l.trait, op: l.op, value: v };
  }
  return {
    event: l.event,
    days: Number(l.days),
    ...(l.measure === "atLeast"
      ? { count: { atLeast: Number(l.n) } }
      : l.measure === "atMost"
        ? { count: { atMost: Number(l.n) } }
        : {}),
    ...(l.measure === "valueOver"
      ? { valueSum: { over: Number(l.n), ...(l.currency && { currency: l.currency }) } }
      : {}),
    ...(l.prop && l.value ? { where: { [l.prop]: l.value } } : {}),
  };
}
const toRule = (match: "all" | "any", lines: Line[]): AudienceRule => {
  const parts = lines.map((l) => (l.not ? { not: leaf(l) } : leaf(l)));
  return match === "all" ? { all: parts } : { any: parts };
};

// A rule the builder can show as lines again, or null for one written by hand.
function toLines(rule: AudienceRule): { match: "all" | "any"; lines: Line[] } | null {
  const parts = "all" in rule ? rule.all : "any" in rule ? rule.any : [rule];
  const lines: Line[] = [];
  for (const p of parts) {
    const not = "not" in p;
    const x = "not" in p ? p.not : p;
    if ("all" in x || "any" in x || "not" in x) return null;
    if ("audience" in x) lines.push({ kind: "audience", not, audience: x.audience });
    else if ("trait" in x)
      lines.push({
        kind: "trait",
        not,
        trait: x.trait,
        op: x.op,
        value:
          x.days !== undefined ? String(x.days) : Array.isArray(x.value) ? x.value.join(", ") : String(x.value ?? ""),
      });
    else {
      const [prop, value] = Object.entries(x.where ?? {})[0] ?? ["", ""];
      const measure = x.valueSum
        ? "valueOver"
        : x.count && "atLeast" in x.count
          ? "atLeast"
          : x.count
            ? "atMost"
            : "once";
      const n = x.valueSum ? x.valueSum.over : x.count ? ("atLeast" in x.count ? x.count.atLeast : x.count.atMost) : 1;
      lines.push({
        kind: "event",
        not,
        event: x.event,
        measure,
        n: String(n),
        ...(x.valueSum?.currency && { currency: x.valueSum.currency }),
        days: String(x.days),
        prop,
        value,
      });
    }
  }
  return { match: "any" in rule ? "any" : "all", lines };
}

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
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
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
                                  aria-label={`See the ${count(live.size)} ${live.size === 1 ? "member" : "members"} of ${a.name}, counted ${ago(live.evaluatedAt)}`}
                                >
                                  <p className="font-display text-2xl leading-none font-semibold underline-offset-4 group-hover:underline">
                                    {count(live.size)}
                                  </p>
                                  <p className="mt-1 text-xs text-muted-foreground">
                                    {live.size === 1 ? "member" : "members"}, {ago(live.evaluatedAt)}
                                  </p>
                                </button>
                              </Members>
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

// A rule that comes filled in, from Journeys or an idea.
type Seed = { name: string; lines: Line[] };
const rule = (name: string, did: string, not: string, days: string, notDays = days, n = "1"): Seed => ({
  name,
  lines: [
    { ...blankEvent, event: did, days, n, measure: n === "1" ? "once" : "atLeast" },
    ...(not ? [{ ...blankEvent, not: true, event: not, days: notDays }] : []),
  ],
});

// B253: audiences worth having, for each way of selling, in a marketer's words.
const IDEAS: { side: "shop" | "leads"; why: string; seed: Seed }[] = [
  {
    side: "shop",
    why: "Remind them what they left",
    seed: rule("Left a cart", "Product Added", "Order Completed", "7"),
  },
  {
    side: "shop",
    why: "Close to buying, one nudge away",
    seed: rule("Started checkout, didn't buy", "Checkout Started", "Order Completed", "14"),
  },
  {
    side: "shop",
    why: "Win them back before they forget you",
    seed: rule("Haven't bought in a month", "Order Completed", "Order Completed", "90", "30"),
  },
  {
    side: "shop",
    why: "Your best customers, and who to find more of",
    seed: rule("Bought twice or more", "Order Completed", "", "90", "90", "2"),
  },
  {
    side: "shop",
    why: "Curious, but nothing caught them yet",
    seed: rule("Looked, never added", "Product Viewed", "Product Added", "30"),
  },
  {
    side: "leads",
    why: "Keep them warm while sales gets to them",
    seed: rule("Leads not qualified yet", "Lead Created", "Lead Qualified", "60"),
  },
  {
    side: "leads",
    why: "Help your team close, with proof and stories",
    seed: rule("Qualified, not a customer yet", "Lead Qualified", "Deal Won", "90"),
  },
  {
    side: "leads",
    why: "Leave them out of ads, or find more like them",
    seed: rule("Customers", "Deal Won", "", "90"),
  },
];

// A value once it has stopped changing.
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

function Ideas({ taken, onPick }: { taken: string[]; onPick: (s: Seed) => void }) {
  const { ws } = useWorkspace();
  const known = useEventNames();
  // Only what can hold someone: its events arrive, and nobody made it already.
  const arrives = new Set((known.data ?? []).filter((e) => e.count > 0).map((e) => e.name));
  const ideas = IDEAS.filter(
    (i) =>
      (ws.kind === "both" || ws.kind === i.side) &&
      !taken.includes(i.seed.name) &&
      i.seed.lines.every((l) => l.kind === "event" && (l.not || arrives.has(l.event))),
  ).slice(0, 6);
  if (!ideas.length) return null;
  return (
    <section aria-labelledby="ideas" className="mt-10">
      <h2 id="ideas" className="text-xl font-semibold">
        Ideas for you
      </h2>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">
        From what your visitors already do. Open one to see who&apos;s in it.
      </p>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {ideas.map((i) => (
          <li key={i.seed.name}>
            <button
              type="button"
              onClick={() => onPick(i.seed)}
              className="group flex h-full w-full items-start gap-3 rounded-xl border bg-card p-4 text-left outline-none transition-[border-color,transform] duration-150 ease-out hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.985]"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{i.seed.name}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{i.why}</span>
              </span>
              <Plus
                className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors duration-150 group-hover:text-foreground"
                aria-hidden
              />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Builder({
  config,
  editing,
  seed,
  targets,
  save,
  done,
}: {
  config: Config;
  editing: string | null;
  seed?: Seed | undefined;
  targets: string[];
  save: (key: string, a: Audience) => void;
  done: () => void;
}) {
  const { path } = useWorkspace();
  const reports = useMoney().data?.currency ?? null;
  const existing = editing ? config.audiences?.[editing] : undefined;
  const start = existing ? toLines(existing.rule) : null;
  const [name, setName] = useState(existing?.name ?? seed?.name ?? "");
  const [match, setMatch] = useState<"all" | "any">(start?.match ?? "all");
  const [lines, setLines] = useState<Line[]>(start?.lines ?? seed?.lines ?? [blank("event")]);
  const [to, setTo] = useState<string[]>(existing?.destinations ?? []);
  const others = Object.entries(config.audiences ?? {}).filter(([k]) => k !== editing);
  const whole = lines.every((l) =>
    l.kind === "event"
      ? l.event && Number(l.days) > 0 && (l.measure === "once" || l.n !== "")
      : l.kind === "trait"
        ? l.trait && (l.op === "exists" || l.value)
        : l.audience,
  );
  const asked = whole ? JSON.stringify(toRule(match, lines)) : null;
  // Counted as the rule changes, once it says something and the marketer pauses.
  const settled = useSettled(asked, 400);
  const size = useQuery({
    queryKey: ["audience-size", path, settled],
    queryFn: () =>
      call<{ size: number; reachable: number }>("POST", `${path}/audiences/size`, { rule: JSON.parse(settled!) }),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 60_000,
  });
  const names = Object.fromEntries(others.map(([k, a]) => [k, a.name]));
  const set = (i: number, l: Line) => setLines(lines.map((x, j) => (j === i ? l : x)));

  function submit(e: FormEvent) {
    e.preventDefault();
    const key = editing ?? slug(name);
    if (!KEY.test(key)) return showError(new Error("Give the audience a name that starts with a letter"));
    const missing = lines.findIndex((l) => l.kind === "event" && !l.event);
    if (missing >= 0) return showError(new Error(`Pick an event for condition ${missing + 1}`));
    if (!whole) return showError(new Error("Finish each condition first"));
    if (!editing && config.audiences?.[key]) return showError(new Error(`There is already an audience called ${name}`));
    save(key, { name: name.trim(), rule: toRule(match, lines), destinations: to });
    done();
    setName("");
    setLines([blank("event")]);
    setTo([]);
  }

  return (
    <form onSubmit={submit} className="grid gap-6">
      <div className="grid gap-2">
        <Label htmlFor="audience-name">Name</Label>
        <Input
          id="audience-name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Lapsed buyers"
          className="max-w-sm"
        />
      </div>
      <fieldset className="grid gap-3">
        <legend className="mb-2 flex items-center gap-2 font-medium">
          People who match
          <Select value={match} onValueChange={(v) => setMatch(v as "all" | "any")}>
            <SelectTrigger aria-label="Match" className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">all of</SelectItem>
              <SelectItem value="any">any of</SelectItem>
            </SelectContent>
          </Select>
        </legend>
        <ol className="grid gap-3" aria-label="Conditions">
          {lines.map((l, i) => (
            <li key={i} className="grid gap-2 rounded-md border px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Select value={l.not ? "not" : "is"} onValueChange={(v) => set(i, { ...l, not: v === "not" })}>
                  <SelectTrigger aria-label={`Condition ${i + 1} holds`} className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="is">They</SelectItem>
                    <SelectItem value="not">They don't</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={l.kind} onValueChange={(v) => set(i, { ...blank(v as Line["kind"]), not: l.not })}>
                  <SelectTrigger aria-label={`Condition ${i + 1} kind`} className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="event">{l.not ? "do something" : "did something"}</SelectItem>
                    <SelectItem value="trait">have a detail</SelectItem>
                    <SelectItem value="audience">belong to an audience</SelectItem>
                  </SelectContent>
                </Select>
                {lines.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ml-auto"
                    aria-label={`Remove condition ${i + 1}`}
                    onClick={() => setLines(lines.filter((_, j) => j !== i))}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                )}
              </div>
              {l.kind === "event" && (
                <EventLine l={l} i={i} props={config.rollups?.[l.event] ?? []} set={(x) => set(i, x)} />
              )}
              {l.kind === "trait" && (
                <div className="flex flex-wrap items-center gap-2">
                  <TraitPicker
                    label={`Condition ${i + 1} detail`}
                    value={l.trait}
                    onChange={(trait) => set(i, { ...l, trait, value: "" })}
                    className="w-52"
                  />
                  <Select value={l.op} onValueChange={(v) => set(i, { ...l, op: v as TraitOp })}>
                    <SelectTrigger aria-label={`Condition ${i + 1} comparison`} className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(TRAIT_OPS).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {l.op !== "exists" && <TraitValue l={l} i={i} set={(value) => set(i, { ...l, value })} />}
                </div>
              )}
              {l.kind === "audience" && (
                <Select value={l.audience} onValueChange={(v) => set(i, { ...l, audience: v })}>
                  <SelectTrigger aria-label={`Condition ${i + 1} audience`} className="w-64">
                    <SelectValue placeholder={others.length ? "Choose an audience" : "No other audiences yet"} />
                  </SelectTrigger>
                  <SelectContent>
                    {others.map(([k, a]) => (
                      <SelectItem key={k} value={k}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </li>
          ))}
        </ol>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setLines([...lines, blank("event")])}>
            <Plus aria-hidden /> Add a condition
          </Button>
        </div>
      </fieldset>

      <div className="rounded-lg border bg-card px-4 py-3.5" aria-busy={size.isFetching}>
        {whole ? (
          <>
            <p className="font-medium">{ruleInWords(toRule(match, lines), names, reports)}</p>
            <p
              role="status"
              className={cn(
                "mt-1 text-sm text-muted-foreground transition-opacity duration-150",
                (size.isFetching || asked !== settled) && "opacity-50",
              )}
            >
              {size.error
                ? (size.error as Error).message
                : !size.data
                  ? "Counting"
                  : size.data.size === 0
                    ? "0 people now. Try a longer time."
                    : `${plural(size.data.size, "person", "people")} now. ${Math.round((size.data.reachable / size.data.size) * 100)}% have an email or phone an ad platform can match.`}
            </p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Finish the rule to see who&apos;s in it.</p>
        )}
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 font-medium">Sync to</legend>
        {targets.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No ad account takes audiences yet.{" "}
            <Link to="../destinations" relative="path" className="underline underline-offset-4">
              Add one
            </Link>
          </p>
        ) : (
          targets.map((t) => (
            <label key={t} className="flex items-center gap-2">
              <Checkbox
                checked={to.includes(t)}
                onCheckedChange={(on) => setTo(on ? [...to, t] : to.filter((x) => x !== t))}
              />
              {t}
            </label>
          ))
        )}
        <p className="text-sm text-muted-foreground">
          Only members who consented are sent. Anyone who leaves is removed at the next sync.
        </p>
      </fieldset>

      <div className="flex gap-2">
        <Button type="submit">{editing ? "Save changes" : "Add to draft"}</Button>
        <Button type="button" variant="ghost" onClick={done}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

// A trait with a few values is picked from them. One with many, such as a city, is typed.
function TraitValue({ l, i, set }: { l: Extract<Line, { kind: "trait" }>; i: number; set: (v: string) => void }) {
  const values = useTraits().data?.find((t) => t.name === l.trait)?.values;
  const label = `Condition ${i + 1} value`;
  if (l.op !== "equals" || !values?.length)
    return <Input aria-label={label} required value={l.value} onChange={(e) => set(e.target.value)} className="w-44" />;
  return (
    <Select value={l.value} onValueChange={set}>
      <SelectTrigger aria-label={label} className="w-44">
        <SelectValue placeholder="Choose" />
      </SelectTrigger>
      <SelectContent>
        {values.map((v) => (
          <SelectItem key={v} value={v}>
            {traitValue(v)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function EventLine({
  l,
  i,
  props,
  set,
}: {
  l: Extract<Line, { kind: "event" }>;
  i: number;
  props: string[];
  set: (l: Line) => void;
}) {
  const reports = useMoney().data?.currency ?? null;
  // Written down with the amount, so it means the same whatever is reported in later (D39).
  useEffect(() => {
    if (l.measure === "valueOver" && !l.currency && reports) set({ ...l, currency: reports });
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <EventPicker
        label={`Condition ${i + 1} event`}
        value={l.event}
        onChange={(event) => set({ ...l, event, prop: "", value: "" })}
        className="w-52"
      />
      <Select value={l.measure} onValueChange={(v) => set({ ...l, measure: v as typeof l.measure })}>
        <SelectTrigger aria-label={`Condition ${i + 1} how often`} className="w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(MEASURES).map(([k, v]) => (
            <SelectItem key={k} value={k}>
              {v}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {l.measure !== "once" && (
        <Input
          aria-label={`Condition ${i + 1} number`}
          type="number"
          min={0}
          required
          value={l.n}
          onChange={(e) => set({ ...l, n: e.target.value })}
          className={l.measure === "valueOver" ? "w-24" : "w-16"}
        />
      )}
      {l.measure === "valueOver" && (
        <CurrencyPicker
          short
          label={`Condition ${i + 1} currency`}
          value={l.currency ?? reports}
          onChange={(c) => c && set({ ...l, currency: c })}
        />
      )}
      {(l.measure === "atLeast" || l.measure === "atMost") && <span>times</span>}
      <span>in the last</span>
      <Input
        aria-label={`Condition ${i + 1} days`}
        type="number"
        min={1}
        required
        value={l.days}
        onChange={(e) => set({ ...l, days: e.target.value })}
        className="w-16"
      />
      <span>days</span>
      {props.length > 0 && (
        <span className="flex basis-full flex-wrap items-center gap-2">
          <span>where</span>
          <Select value={l.prop || "any"} onValueChange={(v) => set({ ...l, prop: v === "any" ? "" : v })}>
            <SelectTrigger aria-label={`Condition ${i + 1} property`} className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">any property</SelectItem>
              {props.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {l.prop && (
            <>
              <span>is</span>
              <Input
                aria-label={`Condition ${i + 1} property value`}
                required
                value={l.value}
                onChange={(e) => set({ ...l, value: e.target.value })}
                className="w-40"
              />
            </>
          )}
        </span>
      )}
    </div>
  );
}

// One tab's note and its add button, above its list.
function TabBar({ note, action }: { note: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <p className="max-w-[62ch] text-sm text-muted-foreground">{note}</p>
      {action}
    </div>
  );
}

// D25: the properties an event is counted by, so a rule can filter by them.
function Properties({
  config,
  edit,
  change,
}: {
  config: Config;
  edit: boolean;
  change: (fn: (c: Config) => void) => void;
}) {
  const rollups = Object.entries(config.rollups ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const [open, setOpen] = useState(false);
  const [event, setEvent] = useState("");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const props = String(new FormData(e.currentTarget).get("props") ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (!event) return showError(new Error("Choose an event"));
    if (!props.length) return;
    change((c) => {
      c.rollups = { ...(c.rollups ?? {}), [event]: props.slice(0, 3) };
    });
    setEvent("");
    setOpen(false);
  }
  const add = edit && (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Plus /> Add properties
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-6">
          <DialogHeader>
            <DialogTitle>Add filter properties</DialogTitle>
            <DialogDescription>Audience rules can then filter this event by them.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel>Event</FieldLabel>
              <EventPicker label="Event" value={event} onChange={setEvent} className="w-full" />
            </Field>
            <Field>
              <FieldLabel htmlFor="rollup-props">Properties</FieldLabel>
              <Input id="rollup-props" name="props" required placeholder="category, brand" />
              <FieldDescription>Up to three, separated by commas.</FieldDescription>
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit">Add to draft</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
  return (
    <>
      <TabBar
        note="Event properties audience rules can filter by, such as an order's category. Counted from when published."
        action={rollups.length > 0 && add}
      />
      {rollups.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No filter properties yet</EmptyTitle>
            <EmptyDescription>Add one to build audiences like "bought a plant".</EmptyDescription>
          </EmptyHeader>
          {add && <EmptyContent>{add}</EmptyContent>}
        </Empty>
      ) : (
        <ItemGroup aria-label="Filter properties" className="rounded-xl border bg-card">
          {rollups.map(([event, props], i) => (
            <div role="listitem" key={event}>
              {i > 0 && <ItemSeparator />}
              <Item className="rounded-none">
                <ItemContent>
                  <ItemTitle className="text-base">{event}</ItemTitle>
                  <ItemDescription>Filter by {props.join(", ")}</ItemDescription>
                </ItemContent>
                {edit && (
                  <ItemActions>
                    <Confirm
                      title={`Stop filtering ${event}?`}
                      description="Audiences that filter by these properties stop matching."
                      action="Remove"
                      onConfirm={() => change((c) => void delete c.rollups![event])}
                    >
                      <Button variant="ghost" size="icon" aria-label={`Stop counting ${event} by its properties`}>
                        <Trash2 />
                      </Button>
                    </Confirm>
                  </ItemActions>
                )}
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
    </>
  );
}

const EVERY = { "1h": "hour", "6h": "6 hours", "1d": "day" } as const;
const MATCH: Record<string, string> = { email: "email", phone: "phone", user_id: "user id" };

// B113: traits read from a warehouse on a schedule.
function TraitQueries({
  config,
  edit,
  change,
  warehouses,
}: {
  config: Config;
  edit: boolean;
  change: (fn: (c: Config) => void) => void;
  warehouses: string[];
}) {
  const { path } = useWorkspace();
  const runs = useQuery({
    queryKey: ["trait-queries", path],
    queryFn: () => get<{ queries: TraitQueryRun[] }>(`${path}/trait-queries`).then((r) => r.queries),
    refetchInterval: 60_000,
  });
  const queries = Object.entries(config.traitQueries ?? {});
  const [open, setOpen] = useState(false);
  const [warehouse, setWarehouse] = useState("");
  const [match, setMatch] = useState("email");
  const [every, setEvery] = useState<keyof typeof EVERY>("1d");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const key = slug(String(f.get("name") ?? ""));
    const sql = String(f.get("sql") ?? "").trim();
    if (!KEY.test(key)) return showError(new Error("Give the query a name that starts with a letter"));
    if (!warehouse) return showError(new Error("Choose the warehouse to read"));
    change((c) => {
      c.traitQueries = { ...(c.traitQueries ?? {}), [key]: { warehouse, sql, match, every } };
    });
    setOpen(false);
  }
  const add =
    edit &&
    (warehouses.length === 0 ? (
      <Button variant="outline" asChild>
        <Link to="../destinations" relative="path">
          Add a warehouse first
        </Link>
      </Button>
    ) : (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="outline">
            <Plus /> New query
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-xl">
          <form onSubmit={submit} className="grid gap-6">
            <DialogHeader>
              <DialogTitle>New trait query</DialogTitle>
              <DialogDescription>
                The first column finds the person. Every other column becomes a trait.
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="query-name">Name</FieldLabel>
                <Input id="query-name" name="name" required placeholder="lifetime value" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field>
                  <FieldLabel>Warehouse</FieldLabel>
                  <Select value={warehouse} onValueChange={setWarehouse}>
                    <SelectTrigger aria-label="Warehouse" className="w-full">
                      <SelectValue placeholder="Choose" />
                    </SelectTrigger>
                    <SelectContent>
                      {warehouses.map((w) => (
                        <SelectItem key={w} value={w}>
                          {w}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>First column is</FieldLabel>
                  <Select value={match} onValueChange={setMatch}>
                    <SelectTrigger aria-label="First column is" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(MATCH).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v === "email" ? "an email" : `a ${v}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>Runs every</FieldLabel>
                  <Select value={every} onValueChange={(v) => setEvery(v as typeof every)}>
                    <SelectTrigger aria-label="Every" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(EVERY).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="query-sql">Query</FieldLabel>
                <Textarea
                  id="query-sql"
                  name="sql"
                  required
                  rows={5}
                  className="font-mono text-sm"
                  placeholder="select email, lifetime_value, tier from crm.customers"
                />
                <FieldDescription>Read only. It never adds people.</FieldDescription>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="submit">Add to draft</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    ));
  return (
    <>
      <TabBar
        note="Traits read from your warehouse on a schedule, to build audiences on."
        action={queries.length > 0 && add}
      />
      {queries.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Database />
            </EmptyMedia>
            <EmptyTitle>No trait queries yet</EmptyTitle>
            <EmptyDescription>Bring in traits like lifetime value or tier from your warehouse.</EmptyDescription>
          </EmptyHeader>
          {add && <EmptyContent>{add}</EmptyContent>}
        </Empty>
      ) : (
        <ItemGroup aria-label="Trait queries" className="rounded-xl border bg-card">
          {queries.map(([key, q], i) => {
            const run = runs.data?.find((r) => r.key === key);
            return (
              <div role="listitem" key={key} className="min-w-0">
                {i > 0 && <ItemSeparator />}
                <Item className="flex-nowrap items-start rounded-none">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="text-base">{key}</ItemTitle>
                    <ItemDescription>
                      From {q.warehouse}, by {MATCH[q.match] ?? q.match}, every{" "}
                      {EVERY[q.every as keyof typeof EVERY] ?? q.every}
                    </ItemDescription>
                    <pre
                      className="mt-1 w-full truncate rounded-md bg-muted/60 px-3 py-2 font-mono text-xs"
                      title={q.sql}
                    >
                      {q.sql}
                    </pre>
                    <p
                      className={`text-sm ${run?.lastError ? "text-fault" : "text-muted-foreground"}`}
                      role={run?.lastError ? "alert" : undefined}
                    >
                      {!run?.lastRunAt
                        ? "Not run yet."
                        : run.lastError
                          ? `Failed ${ago(run.lastRunAt)}: ${run.lastError}`
                          : `Ran ${ago(run.lastRunAt)}. ${count(run.rows ?? 0)} rows, ${count(run.matched ?? 0)} matched a person.`}
                    </p>
                  </ItemContent>
                  {edit && (
                    <ItemActions>
                      <Confirm
                        title={`Remove ${key}?`}
                        description="Its traits stop updating."
                        action="Remove"
                        onConfirm={() => change((c) => void delete c.traitQueries![key])}
                      >
                        <Button variant="ghost" size="icon" aria-label={`Remove ${key}`}>
                          <Trash2 />
                        </Button>
                      </Confirm>
                    </ItemActions>
                  )}
                </Item>
              </div>
            );
          })}
        </ItemGroup>
      )}
    </>
  );
}

// B222: who is in an audience now, newest joiners first, each opening their profile.
function Members({ audience, name, children }: { audience: string; name: string; children: ReactNode }) {
  const { path } = useWorkspace();
  const [open, setOpen] = useState(false);
  const q = useInfiniteQuery({
    queryKey: ["audience-members", path, audience],
    queryFn: ({ pageParam }) =>
      get<AudienceMembers>(
        `${path}/audiences/${audience}/members${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    enabled: open,
  });
  const first = q.data?.pages[0];
  const members = q.data?.pages.flatMap((p) => p.members) ?? [];
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{name}</SheetTitle>
          <SheetDescription>
            {first
              ? `${count(first.total)} ${first.total === 1 ? "person" : "people"} in it now, newest first.`
              : "Who is in it now."}
          </SheetDescription>
        </SheetHeader>
        {q.error ? (
          <Failed error={q.error} retry={() => q.refetch()} />
        ) : !q.data ? (
          <div className="grid place-items-center py-10">
            <Spinner />
          </div>
        ) : members.length === 0 ? (
          <p className="px-4 text-sm text-muted-foreground">No one is in it right now.</p>
        ) : (
          <ItemGroup aria-label={`Members of ${name}`} className="mx-4 mb-4 rounded-xl border bg-card">
            {members.map((m, i) => {
              const who = m.name ?? m.email ?? m.phone ?? m.userId ?? "Anonymous visitor";
              return (
                <div role="listitem" key={m.id}>
                  {i > 0 && <ItemSeparator />}
                  <Item asChild size="sm" className="flex-nowrap rounded-none">
                    <Link to={`../profiles/${m.id}`} relative="path">
                      <Face name={who} className="size-8 text-xs" />
                      <ItemContent className="min-w-0 gap-0">
                        <ItemTitle className="block w-full truncate">{who}</ItemTitle>
                        <ItemDescription className="truncate">
                          {m.name && m.email ? m.email : `Joined ${ago(m.joinedAt)}`}
                        </ItemDescription>
                      </ItemContent>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </Item>
                </div>
              );
            })}
          </ItemGroup>
        )}
        <ShowMore q={q} what="members" />
      </SheetContent>
    </Sheet>
  );
}
