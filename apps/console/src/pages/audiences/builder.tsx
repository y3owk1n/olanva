import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Link } from "react-router";
import { CurrencyPicker } from "@/components/currency-picker";
import { EventPicker } from "@/components/event-picker";
import { TraitPicker, useTraits } from "@/components/trait-picker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { type Audience, type Config, type TraitOp, call } from "@/lib/api";
import { plural } from "@/lib/format";
import { useMoney } from "@/lib/money";
import { ruleInWords, traitValue } from "@/lib/rule-words";
import { cn } from "@/lib/utils";
import { showError, useWorkspace } from "@/lib/workspace";
import { type Seed } from "@/pages/audiences/ideas";
import { KEY, type Line, MEASURES, TRAIT_OPS, blank, slug, toLines, toRule } from "@/pages/audiences/lines";
import { SAYS_IT } from "@/lib/missing";

// A value once it has stopped changing.
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export function Builder({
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
    ...SAYS_IT,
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
