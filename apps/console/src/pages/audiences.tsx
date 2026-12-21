import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/app/shell";
import { call, get, type Audience, type AudienceRule, type AudienceStatus, type Config, type TraitOp, type TraitQueryRun } from "@/lib/api";
import { ago, count } from "@/lib/format";
import { can, Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";
import { SyncLine, useCatalogue } from "./destinations";
import { Section } from "./settings";

const KEY = /^[a-z][a-z0-9_-]{0,62}$/;
const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 63);

const MEASURES = { once: "at least once", atLeast: "at least", atMost: "at most", valueOver: "with a total value over" } as const;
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
  | { kind: "event"; not: boolean; event: string; measure: keyof typeof MEASURES; n: string; days: string; prop: string; value: string }
  | { kind: "trait"; not: boolean; trait: string; op: TraitOp; value: string }
  | { kind: "audience"; not: boolean; audience: string };

const blank = (kind: Line["kind"]): Line =>
  kind === "event"
    ? { kind, not: false, event: "", measure: "once", n: "1", days: "30", prop: "", value: "" }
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
    if (l.op === "in") return { trait: l.trait, op: l.op, value: v.split(",").map((x) => x.trim()).filter(Boolean) };
    return { trait: l.trait, op: l.op, value: v };
  }
  return {
    event: l.event,
    days: Number(l.days),
    ...(l.measure === "atLeast" ? { count: { atLeast: Number(l.n) } } : l.measure === "atMost" ? { count: { atMost: Number(l.n) } } : {}),
    ...(l.measure === "valueOver" ? { valueSum: { over: Number(l.n) } } : {}),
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
    else if ("trait" in x) lines.push({ kind: "trait", not, trait: x.trait, op: x.op, value: x.days !== undefined ? String(x.days) : Array.isArray(x.value) ? x.value.join(", ") : String(x.value ?? "") });
    else {
      const [prop, value] = Object.entries(x.where ?? {})[0] ?? ["", ""];
      const measure = x.valueSum ? "valueOver" : x.count && "atLeast" in x.count ? "atLeast" : x.count ? "atMost" : "once";
      const n = x.valueSum ? x.valueSum.over : x.count ? ("atLeast" in x.count ? x.count.atLeast : x.count.atMost) : 1;
      lines.push({ kind: "event", not, event: x.event, measure, n: String(n), days: String(x.days), prop, value });
    }
  }
  return { match: "any" in rule ? "any" : "all", lines };
}

// A rule in words, for the list.
export function describe(rule: AudienceRule, names: Record<string, string>): string {
  if ("all" in rule) return rule.all.map((r) => describe(r, names)).join(", and ");
  if ("any" in rule) return rule.any.map((r) => describe(r, names)).join(", or ");
  if ("not" in rule) return `not (${describe(rule.not, names)})`;
  if ("audience" in rule) return `in ${names[rule.audience] ?? rule.audience}`;
  if ("trait" in rule) {
    const v = rule.days !== undefined ? `${rule.days} days` : rule.value === undefined ? "" : Array.isArray(rule.value) ? rule.value.join(", ") : String(rule.value);
    return `${rule.trait} ${TRAIT_OPS[rule.op]}${v ? ` ${v}` : ""}`;
  }
  const how = rule.valueSum ? `with a total value over ${rule.valueSum.over}` : rule.count ? ("atLeast" in rule.count ? `at least ${rule.count.atLeast} times` : `at most ${rule.count.atMost} times`) : "at least once";
  const where = Object.entries(rule.where ?? {}).map(([k, v]) => ` where ${k} is ${v}`);
  return `did ${rule.event}${where.join("")} ${how} in the last ${rule.days} days`;
}

export function AudiencesPage() {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const catalogue = useCatalogue();
  const status = useQuery({ queryKey: ["audiences", path], queryFn: () => get<{ audiences: AudienceStatus[] }>(`${path}/audiences`).then((r) => r.audiences), refetchInterval: 30_000 });
  const [editing, setEditing] = useState<string | null>(null);
  const edit = can(ws, "edit");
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

  return (
    <>
      <PageHeader
        title="Audiences"
        lede="People who match a rule over their traits and what they did, kept up to date every few minutes and synced to your ad accounts. A new or changed audience waits in the draft until it is published."
      />
      <div className="grid gap-14">
        <Section id="audience-list" title="Your audiences">
          {Object.keys(audiences).length === 0 ? (
            <p className="text-muted-foreground">No audiences yet. Build one below.</p>
          ) : (
            <ul className="grid max-w-3xl gap-4" aria-label="Audiences">
              {Object.entries(audiences)
                .sort(([, a], [, b]) => a.name.localeCompare(b.name))
                .map(([key, a]) => {
                  const live = status.data?.find((s) => s.key === key);
                  return (
                    <li key={key} className="rounded-md border px-5 py-4">
                      <div className="flex flex-wrap items-baseline justify-between gap-3">
                        <h3 className="text-lg font-semibold">{a.name}</h3>
                        {edit && (
                          <div className="flex gap-1">
                            {toLines(a.rule) && (
                              <Button variant="ghost" size="sm" onClick={() => setEditing(key)}>
                                Edit
                              </Button>
                            )}
                            <Button variant="ghost" size="sm" aria-label={`Remove ${a.name}`} onClick={() => change((c) => void delete c.audiences![key])}>
                              <Trash2 aria-hidden />
                            </Button>
                          </div>
                        )}
                      </div>
                      <p className="mt-1">{describe(a.rule, names)}</p>
                      <p className="mt-2 text-sm text-muted-foreground">
                        {!live
                          ? "Not published yet."
                          : live.lastError
                            ? live.lastError
                            : live.size === null
                              ? "Counting its members."
                              : `${count(live.size)} ${live.size === 1 ? "member" : "members"}, counted ${ago(live.evaluatedAt)}.`}
                      </p>
                      {live && live.destinations.length > 0 && (
                        <ul className="mt-3 grid gap-2">
                          {live.destinations.map((d) => (
                            <li key={d.destination}>
                              <SyncLine name={d.destination} d={d} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
            </ul>
          )}
        </Section>

        {edit && (
          <Section id="builder" title={editing ? `Change ${audiences[editing]?.name}` : "New audience"} lede="Before you save, count who it holds now and how many have an email or phone an ad platform can match.">
            <Builder
              key={editing ?? "new"}
              config={config}
              editing={editing}
              targets={targets}
              done={() => setEditing(null)}
              save={(key, a) =>
                change((c) => {
                  c.audiences = { ...(c.audiences ?? {}), [key]: a };
                })
              }
            />
          </Section>
        )}

        <Properties config={config} edit={edit} change={change} />
        <TraitQueries config={config} edit={edit} change={change} warehouses={Object.entries(config.destinations).filter(([, d]) => modules.get(d.module)?.queries).map(([k]) => k)} />
      </div>
    </>
  );
}

function Builder({ config, editing, targets, save, done }: { config: Config; editing: string | null; targets: string[]; save: (key: string, a: Audience) => void; done: () => void }) {
  const { path } = useWorkspace();
  const existing = editing ? config.audiences?.[editing] : undefined;
  const start = existing ? toLines(existing.rule) : null;
  const [name, setName] = useState(existing?.name ?? "");
  const [match, setMatch] = useState<"all" | "any">(start?.match ?? "all");
  const [lines, setLines] = useState<Line[]>(start?.lines ?? [blank("event")]);
  const [to, setTo] = useState<string[]>(existing?.destinations ?? []);
  const events = Object.keys(config.plan).filter((k) => k !== "*").sort();
  const others = Object.entries(config.audiences ?? {}).filter(([k]) => k !== editing);
  const size = useMutation({
    mutationFn: () => call<{ size: number; reachable: number }>("POST", `${path}/audiences/size`, { rule: toRule(match, lines) }),
    onError: showError,
  });
  const set = (i: number, l: Line) => {
    setLines(lines.map((x, j) => (j === i ? l : x)));
    size.reset();
  };

  function submit(e: FormEvent) {
    e.preventDefault();
    const key = editing ?? slug(name);
    if (!KEY.test(key)) return showError(new Error("Give the audience a name that starts with a letter"));
    if (!editing && config.audiences?.[key]) return showError(new Error(`There is already an audience called ${name}`));
    save(key, { name: name.trim(), rule: toRule(match, lines), destinations: to });
    done();
    setName("");
    setLines([blank("event")]);
    setTo([]);
  }

  return (
    <form onSubmit={submit} className="grid max-w-3xl gap-6">
      <div className="grid gap-2">
        <Label htmlFor="audience-name">Name</Label>
        <Input id="audience-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Lapsed buyers" className="max-w-sm" />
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
                    <SelectItem value="event">did an event</SelectItem>
                    <SelectItem value="trait">have a trait</SelectItem>
                    <SelectItem value="audience">belong to an audience</SelectItem>
                  </SelectContent>
                </Select>
                {lines.length > 1 && (
                  <Button type="button" variant="ghost" size="sm" className="ml-auto" aria-label={`Remove condition ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                    <Trash2 aria-hidden />
                  </Button>
                )}
              </div>
              {l.kind === "event" && <EventLine l={l} i={i} events={events} props={config.rollups?.[l.event] ?? []} set={(x) => set(i, x)} />}
              {l.kind === "trait" && (
                <div className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Condition ${i + 1} trait`} required placeholder="plan" value={l.trait} onChange={(e) => set(i, { ...l, trait: e.target.value })} className="w-40" />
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
                  {l.op !== "exists" && <Input aria-label={`Condition ${i + 1} value`} required value={l.value} onChange={(e) => set(i, { ...l, value: e.target.value })} className="w-44" />}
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

      <div className="flex flex-wrap items-center gap-4">
        <Button type="button" variant="outline" disabled={size.isPending} onClick={() => size.mutate()}>
          Count members
        </Button>
        {size.data && (
          <p role="status">
            {count(size.data.size)} {size.data.size === 1 ? "person" : "people"} now.{" "}
            {size.data.size > 0 && `${Math.round((size.data.reachable / size.data.size) * 100)}% have an email or phone an ad platform can match.`}
          </p>
        )}
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 font-medium">Sync to</legend>
        {targets.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No ad account takes audiences yet. Add Meta custom audiences, Google Ads Customer Match or TikTok custom audiences on the{" "}
            <Link to="../destinations" relative="path" className="underline underline-offset-4">
              Destinations
            </Link>{" "}
            page.
          </p>
        ) : (
          targets.map((t) => (
            <label key={t} className="flex items-center gap-2">
              <Checkbox checked={to.includes(t)} onCheckedChange={(on) => setTo(on ? [...to, t] : to.filter((x) => x !== t))} />
              {t}
            </label>
          ))
        )}
        <p className="text-sm text-muted-foreground">Only members who granted the destination's purposes are sent. Someone who leaves, withdraws or is erased is removed at the next sync.</p>
      </fieldset>

      <div className="flex gap-2">
        <Button type="submit">{editing ? "Save changes" : "Add to draft"}</Button>
        {editing && (
          <Button type="button" variant="ghost" onClick={done}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function EventLine({ l, i, events, props, set }: { l: Extract<Line, { kind: "event" }>; i: number; events: string[]; props: string[]; set: (l: Line) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label={`Condition ${i + 1} event`} required list="planned-events" placeholder="Order Completed" value={l.event} onChange={(e) => set({ ...l, event: e.target.value, prop: "", value: "" })} className="w-52" />
      <datalist id="planned-events">
        {events.map((e) => (
          <option key={e} value={e} />
        ))}
      </datalist>
      <Select value={l.measure} onValueChange={(v) => set({ ...l, measure: v as typeof l.measure })}>
        <SelectTrigger aria-label={`Condition ${i + 1} how often`} className="w-52">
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
        <Input aria-label={`Condition ${i + 1} number`} type="number" min={0} required value={l.n} onChange={(e) => set({ ...l, n: e.target.value })} className="w-24" />
      )}
      {(l.measure === "atLeast" || l.measure === "atMost") && <span>times</span>}
      <span>in the last</span>
      <Input aria-label={`Condition ${i + 1} days`} type="number" min={1} required value={l.days} onChange={(e) => set({ ...l, days: e.target.value })} className="w-20" />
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
              <Input aria-label={`Condition ${i + 1} property value`} required value={l.value} onChange={(e) => set({ ...l, value: e.target.value })} className="w-40" />
            </>
          )}
        </span>
      )}
    </div>
  );
}

// D25: the properties an event is counted by, so a rule can filter by them.
function Properties({ config, edit, change }: { config: Config; edit: boolean; change: (fn: (c: Config) => void) => void }) {
  const rollups = config.rollups ?? {};
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const event = String(f.get("event") ?? "").trim();
    const props = String(f.get("props") ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (!event || !props.length) return;
    change((c) => {
      c.rollups = { ...(c.rollups ?? {}), [event]: props.slice(0, 3) };
    });
    e.currentTarget.reset();
  }
  return (
    <Section id="properties" title="Properties to filter by" lede="Up to three properties of an event that audience rules can filter by, such as an order's category. They count from when they are published.">
      {Object.keys(rollups).length > 0 && (
        <ul className="mb-4 grid max-w-3xl gap-2">
          {Object.entries(rollups).map(([event, props]) => (
            <li key={event} className="flex items-center justify-between gap-3 rounded-md border px-4 py-2">
              <span>
                <span className="font-medium">{event}</span> by {props.join(", ")}
              </span>
              {edit && (
                <Button variant="ghost" size="sm" aria-label={`Stop counting ${event} by its properties`} onClick={() => change((c) => void delete c.rollups![event])}>
                  <Trash2 aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <form onSubmit={submit} className="flex max-w-3xl flex-wrap items-end gap-3">
          <div className="grid gap-2">
            <Label htmlFor="rollup-event">Event</Label>
            <Input id="rollup-event" name="event" required list="planned-events-props" placeholder="Order Completed" className="w-52" />
            <datalist id="planned-events-props">
              {Object.keys(config.plan)
                .filter((k) => k !== "*")
                .map((e) => (
                  <option key={e} value={e} />
                ))}
            </datalist>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="rollup-props">Properties, comma separated</Label>
            <Input id="rollup-props" name="props" required placeholder="category, brand" className="w-64" />
          </div>
          <Button type="submit" variant="outline">
            Add to draft
          </Button>
        </form>
      )}
    </Section>
  );
}

// B113: traits read from a warehouse on a schedule.
function TraitQueries({ config, edit, change, warehouses }: { config: Config; edit: boolean; change: (fn: (c: Config) => void) => void; warehouses: string[] }) {
  const { path } = useWorkspace();
  const runs = useQuery({ queryKey: ["trait-queries", path], queryFn: () => get<{ queries: TraitQueryRun[] }>(`${path}/trait-queries`).then((r) => r.queries), refetchInterval: 60_000 });
  const queries = config.traitQueries ?? {};
  const [warehouse, setWarehouse] = useState("");
  const [match, setMatch] = useState("email");
  const [every, setEvery] = useState<"1h" | "6h" | "1d">("1d");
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
    e.currentTarget.reset();
  }
  return (
    <Section
      id="trait-queries"
      title="Traits from your warehouse"
      lede="A query your warehouse answers on a schedule. Its first column finds each person by an identifier, and every other column becomes a trait you can build audiences on. It only reads, and it never adds people."
    >
      {Object.keys(queries).length > 0 && (
        <ul className="mb-4 grid max-w-3xl gap-3" aria-label="Trait queries">
          {Object.entries(queries).map(([key, q]) => {
            const run = runs.data?.find((r) => r.key === key);
            return (
              <li key={key} className="rounded-md border px-4 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-medium">{key}</span>
                  {edit && (
                    <Button variant="ghost" size="sm" aria-label={`Remove ${key}`} onClick={() => change((c) => void delete c.traitQueries![key])}>
                      <Trash2 aria-hidden />
                    </Button>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">
                  From {q.warehouse}, matched by {q.match}, every {q.every === "1d" ? "day" : q.every === "6h" ? "6 hours" : "hour"}.
                </p>
                <pre className="mt-2 overflow-x-auto rounded bg-muted px-3 py-2 text-sm">{q.sql}</pre>
                <p className="mt-2 text-sm" role={run?.lastError ? "alert" : undefined}>
                  {!run?.lastRunAt
                    ? "Not run yet."
                    : run.lastError
                      ? `Failed ${ago(run.lastRunAt)}: ${run.lastError}`
                      : `Ran ${ago(run.lastRunAt)}: ${count(run.rows ?? 0)} rows, ${count(run.matched ?? 0)} matched a profile.`}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {edit &&
        (warehouses.length === 0 ? (
          <p className="text-muted-foreground">Add a warehouse on the Destinations page first.</p>
        ) : (
          <form onSubmit={submit} className="grid max-w-3xl gap-4">
            <div className="flex flex-wrap gap-3">
              <div className="grid gap-2">
                <Label htmlFor="query-name">Name</Label>
                <Input id="query-name" name="name" required placeholder="lifetime value" className="w-52" />
              </div>
              <div className="grid gap-2">
                <Label>Warehouse</Label>
                <Select value={warehouse} onValueChange={setWarehouse}>
                  <SelectTrigger aria-label="Warehouse" className="w-44">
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
              </div>
              <div className="grid gap-2">
                <Label>First column is</Label>
                <Select value={match} onValueChange={setMatch}>
                  <SelectTrigger aria-label="First column is" className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="email">an email</SelectItem>
                    <SelectItem value="phone">a phone</SelectItem>
                    <SelectItem value="user_id">a user id</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label>Every</Label>
                <Select value={every} onValueChange={(v) => setEvery(v as typeof every)}>
                  <SelectTrigger aria-label="Every" className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1h">hour</SelectItem>
                    <SelectItem value="6h">6 hours</SelectItem>
                    <SelectItem value="1d">day</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="query-sql">Query</Label>
              <Textarea id="query-sql" name="sql" required rows={4} className="font-mono" placeholder="select email, lifetime_value, tier from crm.customers" />
            </div>
            <div>
              <Button type="submit" variant="outline">
                Add to draft
              </Button>
            </div>
          </form>
        ))}
    </Section>
  );
}
