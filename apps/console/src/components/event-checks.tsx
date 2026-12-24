import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Check, Plus, Trash2 } from "lucide-react";
import { Json, Reveal } from "@/components/reveal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { get, type Kind, type PlanEntry, type PropertySchema, type ViolationRule } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago } from "@/lib/format";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";
import { lost } from "@/lib/missing";

export type Plan = Record<string, PlanEntry>;

const TYPES: Partial<Record<Kind, string>> = {
  string: "Text",
  number: "Number",
  integer: "Whole number",
  boolean: "Yes or no",
  array: "List",
  object: "Group of details",
};
export const ON_VIOLATION = {
  flag: "Send it on, and list it under Problems",
  block: "Hold it back, kept in the raw log for replay",
};
export const UNPLANNED = {
  allow: "Send them on",
  flag: "Send them on, and list them under Problems",
  block: "Hold them back, kept in the raw log for replay",
};

export function useProblems() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["violations", path],
    queryFn: () => get<{ since: string; rules: ViolationRule[] }>(`${path}/violations`),
    refetchInterval: 30_000,
  });
}

// What each event should carry. Every one that arrives is checked against it.
export function Details({
  name,
  entry,
  edit,
  change,
}: {
  name: string;
  entry: PlanEntry;
  edit: boolean;
  change: (fn: (e: PlanEntry) => void) => void;
}) {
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
  // Edits the schema, creating it on first use.
  const schema = (fn: (s: NonNullable<PlanEntry["properties"]>) => void) =>
    change((e) => {
      e.properties ??= { type: "object", properties: {} };
      e.properties.properties ??= {};
      fn(e.properties);
      if (e.properties.required?.length === 0) delete e.properties.required;
    });
  return (
    <div className="grid gap-4">
      {Object.keys(props).length > 0 && (
        <Table aria-label={`${name} details`}>
          <TableHeader>
            <TableRow>
              <TableHead>Detail</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Always there</TableHead>
              <TableHead>Personal</TableHead>
              <TableHead className="sr-only">Remove</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Object.entries(props).map(([p, s]) => (
              <TableRow key={p}>
                <TableCell className="font-medium">{p}</TableCell>
                <TableCell>{typeLabel(s)}</TableCell>
                <TableCell>
                  <Checkbox
                    aria-label={`${p} is always there`}
                    checked={required.has(p)}
                    disabled={!edit}
                    onCheckedChange={(on) =>
                      schema(
                        (s) =>
                          void (s.required = on
                            ? [...(s.required ?? []), p]
                            : (s.required ?? []).filter((r) => r !== p)),
                      )
                    }
                  />
                </TableCell>
                <TableCell>
                  <Checkbox
                    aria-label={`${p} is personal`}
                    checked={personal.has(`properties.${p}`)}
                    disabled={!edit}
                    onCheckedChange={(on) => mark(p, on === true)}
                  />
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
                          if (e.properties?.required)
                            e.properties.required = e.properties.required.filter((r) => r !== p);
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
      {edit && (
        <AddProperty
          event={name}
          taken={Object.keys(props)}
          add={(p, type, req) =>
            schema((s) => {
              s.properties![p] = { type };
              if (req) s.required = [...(s.required ?? []), p];
            })
          }
        />
      )}
    </div>
  );
}

// Traits kept encrypted beyond the defaults, on identify calls and on events' context.traits.
export function PersonalTraits({
  traits,
  edit,
  change,
}: {
  traits: string[];
  edit: boolean;
  change: (fn: (p: Plan) => void) => void;
}) {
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
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`${t} is not personal`}
                  onClick={() => set(traits.filter((x) => x !== t))}
                >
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

function AddProperty({
  event,
  taken,
  add,
}: {
  event: string;
  taken: string[];
  add: (name: string, type: Kind, required: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [type, setType] = useState<Kind>("string");
  const [required, setRequired] = useState(true);
  const [problem, setProblem] = useState("");
  const id = event.replace(/\W+/g, "-");
  function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!/^[\w$-]{1,100}$/.test(n)) return setProblem("Use letters, digits and _, such as price.");
    if (taken.includes(n)) return setProblem(`${n} is already listed.`);
    add(n, type, required);
    setName("");
    setProblem("");
  }
  return (
    <form onSubmit={submit} aria-label={`Add a detail to ${event}`} className="flex flex-wrap items-start gap-2">
      <div className="grid gap-1">
        <Input
          aria-label="Detail"
          placeholder="price"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-44"
          aria-invalid={problem ? true : undefined}
          aria-describedby={`prop-problem-${id}`}
        />
        <p id={`prop-problem-${id}`} className="text-sm text-fault" role={problem ? "alert" : undefined}>
          {problem}
        </p>
      </div>
      <Select value={type} onValueChange={(v) => setType(v as Kind)}>
        <SelectTrigger aria-label="Kind" className="w-44">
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
        <Checkbox checked={required} onCheckedChange={(on) => setRequired(on === true)} /> Always there
      </label>
      <Button type="submit" variant="outline">
        Add detail
      </Button>
    </form>
  );
}

// B63: what broke, by rule, over the last 7 days.
export function Problems({
  v,
  event,
}: {
  v: UseQueryResult<{ since: string; rules: ViolationRule[] }>;
  event?: string;
}) {
  const { ws } = useWorkspace();
  const draft = useDraft();
  if (lost(v)) return <Failed error={v.error} retry={() => v.refetch()} />;
  if (!v.data) return null;
  const rules = v.data.rules.filter((r) => !event || r.event === event);
  const plan = draft.data?.config.plan;
  const edit = can(ws, "edit") && !!plan;
  const told = (plan?.["*"]?.unplanned ?? "allow") !== "allow";
  const off = (name: string) => !!plan && !(name in plan) && told;
  const left = rules.filter((r) => r.rule === "unplanned" && off(r.event));
  const change = (fn: (p: Plan) => void) =>
    draft.save.mutate((cfg) => {
      fn(cfg.plan);
      return cfg;
    });
  if (rules.length === 0)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>No problems in 7 days</EmptyTitle>
          <EmptyDescription>Everything arrived with what it should carry.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <div className="grid gap-4">
      {edit && !event && left.length > 0 && (
        <section
          aria-labelledby="off-list"
          className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-card p-5"
        >
          <div className="min-w-0 flex-1 basis-80">
            <h2 id="off-list" className="font-semibold">
              {left.length === 1 ? "An event comes in that isn't" : `${left.length} events come in that aren't`} on your
              list
            </h2>
            <p className="max-w-[62ch] text-sm text-muted-foreground">
              {left.some((r) => r.action === "block")
                ? "They are held back from your tools until you add them."
                : "Nothing is broken, and they still reach your tools."}{" "}
              Add the ones you know. One you don&apos;t recognise may be a typing mistake in your site&apos;s code.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={draft.save.isPending}
              onClick={() =>
                change((p) => {
                  const all = { ...p["*"] };
                  delete all.unplanned;
                  if (Object.keys(all).length) p["*"] = all;
                  else delete p["*"];
                })
              }
            >
              Allow any event
            </Button>
            <Button
              disabled={draft.save.isPending}
              onClick={() => change((p) => left.forEach((r) => void (p[r.event] ??= {})))}
            >
              <Plus /> {left.length === 1 ? "Add it" : `Add all ${left.length}`}
            </Button>
          </div>
        </section>
      )}
      <ItemGroup aria-label="Problems" className="rounded-xl border bg-card">
        {rules.map((r, i) => (
          <div role="listitem" key={`${r.event}\n${r.rule}`}>
            {i > 0 && <ItemSeparator />}
            <Item className="flex-nowrap items-start rounded-none max-sm:flex-wrap">
              <ItemContent className="min-w-0 max-sm:basis-full">
                <ItemTitle className="text-base">
                  {r.event}: {r.rule === "unplanned" ? "not on your list" : r.message}
                </ItemTitle>
                <ItemDescription>
                  {r.total} in 7 days, last {ago(r.lastSeenAt)}.{" "}
                  <span className={r.action === "block" ? "text-fault" : "text-caution"}>
                    {r.action === "block" ? "Held back" : "Sent on"}
                  </span>
                </ItemDescription>
                <PerDay since={v.data.since} days={r.days} />
                <Reveal label="Latest event" className="mt-1">
                  <Json value={r.sample} />
                </Reveal>
              </ItemContent>
              {edit && (
                <ItemActions>
                  {r.rule !== "unplanned" ? (
                    !event && (
                      <Button variant="outline" size="sm" asChild>
                        <Link to={encodeURIComponent(r.event)}>See what it should carry</Link>
                      </Button>
                    )
                  ) : off(r.event) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={draft.save.isPending}
                      aria-label={`Add to your list, ${r.event}`}
                      onClick={() => change((p) => void (p[r.event] ??= {}))}
                    >
                      <Plus /> Add to your list
                    </Button>
                  ) : (
                    <span className="flex items-center gap-1.5 text-sm text-draft">
                      <Check className="size-4" aria-hidden /> Solved when you publish
                    </span>
                  )}
                </ItemActions>
              )}
            </Item>
          </div>
        ))}
      </ItemGroup>
    </div>
  );
}

function PerDay({ since, days }: { since: string; days: { day: string; count: number }[] }) {
  const counts = new Map(days.map((d) => [d.day, d.count]));
  const start = new Date(`${since}T00:00:00Z`).getTime();
  const week = Array.from({ length: 7 }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  return <DayCounts days={week.map((day) => ({ day, count: counts.get(day) ?? 0 }))} />;
}
