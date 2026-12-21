import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/app/shell";
import { get, type PlanEntry, type PropertySchema, type ViolationRule } from "@/lib/api";
import { DayCounts } from "@/lib/day-counts";
import { ago } from "@/lib/format";
import { can, Failed, useDraft, useWorkspace } from "@/lib/workspace";
import { Section } from "./settings";

type Plan = Record<string, PlanEntry>;

const TYPES: Record<string, string> = { string: "Text", number: "Number", integer: "Whole number", boolean: "Yes or no", array: "List", object: "Group of fields" };
const ON_VIOLATION = { flag: "Send it on and list it as a violation", block: "Hold it back, kept in the raw log for replay" };
const UNPLANNED = { allow: "Send them on", flag: "Send them on and list them as violations", block: "Hold them back, kept in the raw log for replay" };
const NAME = /^\S(.{0,198}\S)?$/;

export function PlanPage() {
  const { ws } = useWorkspace();
  const draft = useDraft();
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

  return (
    <>
      <PageHeader title="Tracking plan" lede="The events your site and backend should send, and the properties each one carries. The collector checks every event against the published plan. Changes go to the draft." />
      <div className="grid gap-14">
        <Section id="events" title="Planned events" lede="An event with properties listed here must carry them with the right types. Properties not listed are allowed.">
          <div className="grid max-w-3xl gap-8">
            {names.length === 0 && <p className="text-muted-foreground">No events are planned yet, so every event is checked only by the rule for events not in the plan.</p>}
            {names.map((n) => (
              <PlannedEvent key={n} name={n} entry={plan[n]!} edit={edit} change={(fn) => change((p) => fn(p[n]!))} remove={() => change((p) => void delete p[n])} />
            ))}
            {edit && <AddEvent taken={names} add={(n) => change((p) => void (p[n] = {}))} />}
          </div>
        </Section>

        <Section id="unplanned" title="Events not in the plan" lede="What happens to a tracked event whose name is not planned. Page views and identify calls are never held back by this.">
          <div className="grid max-w-md gap-2">
            <Label htmlFor="unplanned-rule">Events not in the plan</Label>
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
              <SelectTrigger id="unplanned-rule">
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
          </div>
        </Section>

        <Section
          id="personal"
          title="Personal fields"
          lede="Kept encrypted in the raw log with a key per person, so erasing someone makes them unreadable for good (D12). Email, phone, name, address, IP address, user id and ids from other tools always are. Mark event properties in each planned event above."
        >
          <PersonalTraits traits={(plan["*"]?.personal ?? []).filter((x) => x.startsWith("traits.")).map((x) => x.slice(7))} edit={edit} change={change} />
        </Section>

        <Violations />
      </div>
    </>
  );
}

function PlannedEvent({ name, entry, edit, change, remove }: { name: string; entry: PlanEntry; edit: boolean; change: (fn: (e: PlanEntry) => void) => void; remove: () => void }) {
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
    <article aria-labelledby={`plan-${id}`} className="rounded-md border px-5 py-4">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h3 id={`plan-${id}`} className="text-lg font-semibold">
          {name}
        </h3>
        {edit && (
          <Button variant="ghost" size="sm" onClick={remove} aria-label={`Remove ${name} from the plan`}>
            <Trash2 aria-hidden /> Remove
          </Button>
        )}
      </div>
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
      <div className="mt-4 grid max-w-md gap-2">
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
    </article>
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

function AddEvent({ taken, add }: { taken: string[]; add: (name: string) => void }) {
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
  }
  return (
    <form onSubmit={submit} className="flex max-w-md flex-wrap items-start gap-2">
      <div className="grid flex-1 gap-1">
        <Input aria-label="Event name" placeholder="Order Completed" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={problem ? true : undefined} aria-describedby="event-problem" />
        <p id="event-problem" className="text-sm text-fault" role={problem ? "alert" : undefined}>
          {problem}
        </p>
      </div>
      <Button type="submit" variant="outline">
        Plan event
      </Button>
    </form>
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
    <form onSubmit={submit} aria-label={`Add a property to ${event}`} className="mt-3 flex flex-wrap items-start gap-2">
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
function Violations() {
  const { path } = useWorkspace();
  const v = useQuery({ queryKey: ["violations", path], queryFn: () => get<{ since: string; rules: ViolationRule[] }>(`${path}/violations`), refetchInterval: 30_000 });
  return (
    <Section id="violations" title="Violations" lede="Events that broke the published plan in the last 7 days, by what broke, with the latest one as it arrived. Personal fields are left out.">
      {v.error ? (
        <Failed error={v.error} retry={() => v.refetch()} />
      ) : !v.data ? null : v.data.rules.length === 0 ? (
        <p className="text-muted-foreground">No violations in the last 7 days.</p>
      ) : (
        <ul className="grid max-w-4xl gap-4" aria-label="Violations">
          {v.data.rules.map((r) => (
            <li key={`${r.event}\n${r.rule}`} className="rounded-md border px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <p className="font-medium">
                  {r.event}: {r.rule === "unplanned" ? "not in the plan" : r.message}
                </p>
                <span className={r.action === "block" ? "text-fault" : "text-caution"}>{r.action === "block" ? "Held back" : "Sent on"}</span>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {r.total} in 7 days, last {ago(r.lastSeenAt)}.
              </p>
              <PerDay since={v.data.since} days={r.days} />
              <details className="mt-3">
                <summary className="cursor-pointer text-sm">Latest event</summary>
                <pre className="mt-2 overflow-x-auto rounded-md bg-secondary px-4 py-3 font-mono text-xs">{JSON.stringify(r.sample, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function PerDay({ since, days }: { since: string; days: { day: string; count: number }[] }) {
  const counts = new Map(days.map((d) => [d.day, d.count]));
  const start = new Date(`${since}T00:00:00Z`).getTime();
  const week = Array.from({ length: 7 }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  return <DayCounts days={week.map((day) => ({ day, count: counts.get(day) ?? 0 }))} />;
}
