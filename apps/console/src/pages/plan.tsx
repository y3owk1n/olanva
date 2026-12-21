import { useState, type FormEvent } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { ListChecks, Plus, Trash2 } from "lucide-react";
import { Confirm } from "@/components/confirm";
import { Json, Reveal } from "@/components/reveal";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/app/shell";
import { useEventNames, type KnownEvent } from "@/components/event-picker";
import { get, type PlanEntry, type PropertySchema, type ViolationRule } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago, count, plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";

type Plan = Record<string, PlanEntry>;

const TYPES: Record<string, string> = { string: "Text", number: "Number", integer: "Whole number", boolean: "Yes or no", array: "List", object: "Group of fields" };
const ON_VIOLATION = { flag: "Send it on and list it as a violation", block: "Hold it back, kept in the raw log for replay" };
const UNPLANNED = { allow: "Send them on", flag: "Send them on and list them as violations", block: "Hold them back, kept in the raw log for replay" };
const NAME = /^\S(.{0,198}\S)?$/;

export function PlanPage() {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<string[]>([]);
  const violations = useQuery({ queryKey: ["violations", path], queryFn: () => get<{ since: string; rules: ViolationRule[] }>(`${path}/violations`), refetchInterval: 30_000 });
  const known = useEventNames();
  const edit = can(ws, "edit");
  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  if (!draft.data) return null;
  const plan = draft.data.config.plan;
  const names = Object.keys(plan)
    .filter((k) => k !== "*")
    .sort();
  const change = (fn: (p: Plan) => void) =>
    draft.save.mutate((cfg) => {
      fn(cfg.plan);
      return cfg;
    });
  const broken = violations.data?.rules.length ?? 0;

  return (
    <>
      <PageHeader title="Tracking plan" lede="The events your site and servers should send. Every event is checked against the published plan.">
        {edit && (
          <AddEvent
            taken={names}
            arriving={(known.data ?? []).filter((e) => e.count > 0 && !names.includes(e.name)).slice(0, 8)}
            add={(n) => {
              change((p) => void (p[n] = {}));
              setOpen((o) => [...o, n]);
              setParams({});
            }}
          />
        )}
      </PageHeader>
      <Tabs value={params.get("tab") ?? "events"} onValueChange={(t) => setParams(t === "events" ? {} : { tab: t })}>
        <TabsList className="mb-4">
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="violations">
            Violations
            {broken > 0 && <Badge className="ml-1 h-5 min-w-5 rounded-full bg-caution/15 px-1.5 text-caution tabular-nums">{broken}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="rules">Rules</TabsTrigger>
        </TabsList>
        <TabsContent value="events">
          {names.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ListChecks />
                </EmptyMedia>
                <EmptyTitle>No events planned yet</EmptyTitle>
                <EmptyDescription>Plan the events that matter, such as Order Completed, and the properties each must carry.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Accordion type="multiple" value={open} onValueChange={setOpen} className="rounded-xl border bg-card">
              {names.map((n) => (
                <PlannedEvent key={n} name={n} entry={plan[n]!} seen={known.data && (known.data.find((e) => e.name === n) ?? null)} edit={edit} change={(fn) => change((p) => fn(p[n]!))} remove={() => change((p) => void delete p[n])} />
              ))}
            </Accordion>
          )}
        </TabsContent>
        <TabsContent value="violations">
          <Violations v={violations} />
        </TabsContent>
        <TabsContent value="rules">
          <div className="divide-y rounded-xl border bg-card">
            <section aria-labelledby="unplanned" className="grid gap-3 p-5">
              <div>
                <h2 id="unplanned" className="font-semibold">
                  Events not in the plan
                </h2>
                <p className="text-sm text-muted-foreground">Page views and identify calls are never held back.</p>
              </div>
              <Select
                value={plan["*"]?.unplanned ?? "allow"}
                disabled={!edit}
                onValueChange={(v) =>
                  change((p) => {
                    const all = { ...p["*"] };
                    if (v === "allow") delete all.unplanned;
                    else all.unplanned = v as "flag" | "block";
                    if (Object.keys(all).length) p["*"] = all;
                    else delete p["*"];
                  })
                }
              >
                <SelectTrigger aria-label="Events not in the plan" className="w-full max-w-md">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(UNPLANNED).map(([k, label]) => (
                    <SelectItem key={k} value={k}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </section>
            <section aria-labelledby="personal" className="grid gap-3 p-5">
              <div>
                <h2 id="personal" className="font-semibold">
                  Personal traits
                </h2>
                <p className="max-w-[62ch] text-sm text-muted-foreground">Encrypted per person, so erasing someone makes them unreadable for good. Email, phone, name, address, IP and user ids always are. Mark event properties on each planned event.</p>
              </div>
              <PersonalTraits traits={(plan["*"]?.personal ?? []).filter((x) => x.startsWith("traits.")).map((x) => x.slice(7))} edit={edit} change={change} />
            </section>
          </div>
        </TabsContent>
      </Tabs>
    </>
  );
}

// seen: what arrived in 30 days, null for nothing, undefined while loading.
function PlannedEvent({ name, entry, seen, edit, change, remove }: { name: string; entry: PlanEntry; seen: KnownEvent | null | undefined; edit: boolean; change: (fn: (e: PlanEntry) => void) => void; remove: () => void }) {
  const props = entry.properties?.properties ?? {};
  const required = new Set(entry.properties?.required ?? []);
  const personal = new Set(entry.personal ?? []);
  const mark = (p: string, on: boolean) =>
    change((e) => {
      const next = (e.personal ?? []).filter((x) => x !== `properties.${p}`);
      if (on) next.push(`properties.${p}`);
      if (next.length) e.personal = next;
      else delete e.personal;
    });
  // Edits the properties schema, creating it on first use.
  const schema = (fn: (s: NonNullable<PlanEntry["properties"]>) => void) =>
    change((e) => {
      e.properties ??= { type: "object", properties: {} };
      e.properties.properties ??= {};
      fn(e.properties);
      if (e.properties.required?.length === 0) delete e.properties.required;
    });
  const id = name.replace(/\W+/g, "-");

  return (
    <AccordionItem value={name} className="px-5">
      <AccordionTrigger className="items-center hover:no-underline">
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-base font-medium">{name}</span>
          <span className="text-sm font-normal text-muted-foreground">{Object.keys(props).length === 0 ? "Any properties" : plural(Object.keys(props).length, "property", "properties")}</span>
          {seen !== undefined && (
            <span className={cn("text-sm font-normal", seen?.count ? "text-muted-foreground" : "text-caution")}>
              {seen?.count ? `${count(seen.count)} in 30 days, last seen ${ago(seen.lastSeenAt!)}` : "Not seen in 30 days"}
            </span>
          )}
        </span>
        {entry.onViolation === "block" && <Badge variant="secondary">Held back if broken</Badge>}
      </AccordionTrigger>
      <AccordionContent>
      <article aria-label={name} className="grid gap-4">
      {Object.keys(props).length > 0 && (
        <Table aria-label={`${name} properties`}>
          <TableHeader>
            <TableRow>
              <TableHead>Property</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Required</TableHead>
              <TableHead>Personal</TableHead>
              <TableHead className="sr-only">Remove</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Object.entries(props).map(([p, s]) => (
              <TableRow key={p}>
                <TableCell className="font-mono">{p}</TableCell>
                <TableCell>{typeLabel(s)}</TableCell>
                <TableCell>
                  <Checkbox
                    aria-label={`${p} is required`}
                    checked={required.has(p)}
                    disabled={!edit}
                    onCheckedChange={(on) => schema((s) => void (s.required = on ? [...(s.required ?? []), p] : (s.required ?? []).filter((r) => r !== p)))}
                  />
                </TableCell>
                <TableCell>
                  <Checkbox aria-label={`${p} is personal`} checked={personal.has(`properties.${p}`)} disabled={!edit} onCheckedChange={(on) => mark(p, on === true)} />
                </TableCell>
                <TableCell className="text-right">
                  {edit && (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove ${p}`}
                      onClick={() =>
                        change((e) => {
                          delete e.properties?.properties?.[p];
                          if (e.properties?.required) e.properties.required = e.properties.required.filter((r) => r !== p);
                          if (e.properties?.required?.length === 0) delete e.properties.required;
                          e.personal = (e.personal ?? []).filter((x) => x !== `properties.${p}`);
                          if (!e.personal.length) delete e.personal;
                        })
                      }
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {edit && <AddProperty event={name} taken={Object.keys(props)} add={(p, type, req) =>
            schema((s) => {
              s.properties![p] = { type };
              if (req) s.required = [...(s.required ?? []), p];
            })
          } />}
      <div className="flex flex-wrap items-end justify-between gap-3 border-t pt-4">
      <div className="grid w-full max-w-sm gap-2">
        <Label htmlFor={`violation-${id}`}>When a {name} event breaks this plan</Label>
        <Select value={entry.onViolation ?? "flag"} disabled={!edit} onValueChange={(v) => change((e) => void (e.onViolation = v as "flag" | "block"))}>
          <SelectTrigger id={`violation-${id}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(ON_VIOLATION).map(([k, label]) => (
              <SelectItem key={k} value={k}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {edit && (
        <Confirm title={`Remove ${name} from the plan?`} description="Its events are then treated as not in the plan." action="Remove" onConfirm={remove}>
          <Button variant="ghost" className="text-muted-foreground hover:text-destructive" aria-label={`Remove ${name} from the plan`}>
            <Trash2 /> Remove
          </Button>
        </Confirm>
      )}
      </div>
      </article>
      </AccordionContent>
    </AccordionItem>
  );
}

// Traits kept encrypted beyond the defaults, on identify calls and on events' context.traits.
function PersonalTraits({ traits, edit, change }: { traits: string[]; edit: boolean; change: (fn: (p: Plan) => void) => void }) {
  const [name, setName] = useState("");
  const set = (next: string[]) =>
    change((p) => {
      const all = { ...p["*"] };
      const others = (all.personal ?? []).filter((x) => !x.startsWith("traits.") && !x.startsWith("context.traits."));
      const personal = [...others, ...next.flatMap((t) => [`traits.${t}`, `context.traits.${t}`])];
      if (personal.length) all.personal = personal;
      else delete all.personal;
      if (Object.keys(all).length) p["*"] = all;
      else delete p["*"];
    });
  function submit(e: FormEvent) {
    e.preventDefault();
    const t = name.trim();
    if (!/^[A-Za-z0-9_$-]{1,100}$/.test(t) || traits.includes(t)) return;
    set([...traits, t]);
    setName("");
  }
  return (
    <div className="grid max-w-md gap-3">
      {traits.length === 0 ? (
        <p className="text-muted-foreground">No other traits are marked.</p>
      ) : (
        <ul className="flex flex-wrap gap-2" aria-label="Personal traits">
          {traits.map((t) => (
            <li key={t} className="flex items-center gap-1 rounded-md border py-0.5 pr-1 pl-2.5 font-mono text-sm">
              {t}
              {edit && (
                <Button variant="ghost" size="sm" aria-label={`${t} is not personal`} onClick={() => set(traits.filter((x) => x !== t))}>
                  <Trash2 aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <form onSubmit={submit} className="flex items-end gap-2">
          <div className="grid flex-1 gap-2">
            <Label htmlFor="personal-trait">Trait</Label>
            <Input id="personal-trait" value={name} onChange={(e) => setName(e.target.value)} placeholder="birthday" />
          </div>
          <Button type="submit" variant="outline">
            Mark as personal
          </Button>
        </form>
      )}
    </div>
  );
}

function typeLabel(s: PropertySchema): string {
  const t = [s.type ?? []].flat().filter((x) => x !== "null");
  const label = t.map((x) => TYPES[x] ?? x).join(" or ") || "Any";
  return [s.type ?? []].flat().includes("null") ? `${label}, or empty` : label;
}

// arriving: events the site sends that the plan doesn't list yet, to plan in one click.
function AddEvent({ taken, arriving, add }: { taken: string[]; arriving: KnownEvent[]; add: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState("");
  function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!NAME.test(n) || n === "*") return setProblem("Name the event as your code sends it, such as Order Completed.");
    if (taken.includes(n)) return setProblem(`${n} is already planned.`);
    add(n);
    setName("");
    setProblem("");
    setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Plan an event
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-6">
          <DialogHeader>
            <DialogTitle>Plan an event</DialogTitle>
            <DialogDescription>Then list the properties it must carry.</DialogDescription>
          </DialogHeader>
          <Field data-invalid={problem ? true : undefined}>
            <FieldLabel htmlFor="event-name">Event name</FieldLabel>
            <Input id="event-name" autoFocus placeholder="Order Completed" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={problem ? true : undefined} />
            {problem ? <FieldError>{problem}</FieldError> : <FieldDescription>As your code sends it.</FieldDescription>}
          </Field>
          {arriving.length > 0 && (
            <section aria-label="Arriving, not planned yet" className="grid gap-2">
              <p className="text-sm font-medium">Arriving in the last 30 days, not planned yet</p>
              <div className="flex flex-wrap gap-2">
                {arriving.map((e) => (
                  <Button
                    key={e.name}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      add(e.name);
                      setOpen(false);
                    }}
                  >
                    {e.name}
                    <span className="text-muted-foreground tabular-nums">{count(e.count)}</span>
                  </Button>
                ))}
              </div>
            </section>
          )}
          <DialogFooter>
            <Button type="submit">Plan event</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddProperty({ event, taken, add }: { event: string; taken: string[]; add: (name: string, type: string, required: boolean) => void }) {
  const [name, setName] = useState("");
  const [type, setType] = useState("string");
  const [required, setRequired] = useState(true);
  const [problem, setProblem] = useState("");
  const id = event.replace(/\W+/g, "-");
  function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!/^[\w$-]{1,100}$/.test(n)) return setProblem("Letters, digits, _, $ and -, as your code names the property.");
    if (taken.includes(n)) return setProblem(`${n} is already listed.`);
    add(n, type, required);
    setName("");
    setProblem("");
  }
  return (
    <form onSubmit={submit} aria-label={`Add a property to ${event}`} className="flex flex-wrap items-start gap-2">
      <div className="grid gap-1">
        <Input aria-label="Property" placeholder="revenue" value={name} onChange={(e) => setName(e.target.value)} className="w-44" aria-invalid={problem ? true : undefined} aria-describedby={`prop-problem-${id}`} />
        <p id={`prop-problem-${id}`} className="text-sm text-fault" role={problem ? "alert" : undefined}>
          {problem}
        </p>
      </div>
      <Select value={type} onValueChange={setType}>
        <SelectTrigger aria-label="Type" className="w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(TYPES).map(([k, label]) => (
            <SelectItem key={k} value={k}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <label className="flex h-9 items-center gap-2 text-sm">
        <Checkbox checked={required} onCheckedChange={(on) => setRequired(on === true)} /> Required
      </label>
      <Button type="submit" variant="outline">
        Add property
      </Button>
    </form>
  );
}

// B63: what broke, by rule, over the last 7 days.
function Violations({ v }: { v: UseQueryResult<{ since: string; rules: ViolationRule[] }> }) {
  if (v.error) return <Failed error={v.error} retry={() => v.refetch()} />;
  if (!v.data) return null;
  if (v.data.rules.length === 0)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No violations in 7 days</EmptyTitle>
          <EmptyDescription>Every event matched the published plan.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <ItemGroup aria-label="Violations" className="rounded-xl border bg-card">
      {v.data.rules.map((r, i) => (
        <div role="listitem" key={`${r.event}\n${r.rule}`}>
          {i > 0 && <ItemSeparator />}
          <Item className="flex-nowrap items-start rounded-none max-sm:flex-wrap">
            <ItemContent className="min-w-0">
              <ItemTitle className="text-base">
                {r.event}: {r.rule === "unplanned" ? "not in the plan" : r.message}
              </ItemTitle>
              <ItemDescription>
                {r.total} in 7 days, last {ago(r.lastSeenAt)}. <span className={r.action === "block" ? "text-fault" : "text-caution"}>{r.action === "block" ? "Held back" : "Sent on"}</span>
              </ItemDescription>
              <PerDay since={v.data.since} days={r.days} />
              <Reveal label="Latest event" className="mt-1">
                <Json value={r.sample} />
              </Reveal>
            </ItemContent>
          </Item>
        </div>
      ))}
    </ItemGroup>
  );
}

function PerDay({ since, days }: { since: string; days: { day: string; count: number }[] }) {
  const counts = new Map(days.map((d) => [d.day, d.count]));
  const start = new Date(`${since}T00:00:00Z`).getTime();
  const week = Array.from({ length: 7 }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  return <DayCounts days={week.map((day) => ({ day, count: counts.get(day) ?? 0 }))} />;
}
