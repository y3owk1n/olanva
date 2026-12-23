import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Condition, FieldRule, Rule, Scalar, Transform } from "@/lib/api";

// A typed value from a text box: numbers and true or false as themselves, the rest as text.
const scalarOf = (t: string): Scalar =>
  t === "true" ? true : t === "false" ? false : t.trim() !== "" && !Number.isNaN(Number(t)) ? Number(t) : t;

const textOf = (v: unknown) => (v === undefined ? "" : String(v));

const OPS: Record<Condition["op"], string> = {
  equals: "equals",
  in: "is one of",
  exists: "is set",
  missing: "is not set",
};

const TRANSFORMS: Record<
  Transform["op"],
  { label: string; param?: "by" | "digits" | "value" | "separator" | "field" }
> = {
  lowercase: { label: "Lowercase" },
  uppercase: { label: "Uppercase" },
  trim: { label: "Trim spaces" },
  toNumber: { label: "As a number" },
  toString: { label: "As text" },
  multiply: { label: "Multiply by", param: "by" },
  divide: { label: "Divide by", param: "by" },
  round: { label: "Round to digits", param: "digits" },
  default: { label: "When missing, use", param: "value" },
  join: { label: "Join list with", param: "separator" },
  pick: { label: "From each product, take", param: "field" },
};

function transformOf(op: Transform["op"], param: string): Transform {
  switch (op) {
    case "multiply":
    case "divide":
      return { op, by: Number(param) };
    case "round":
      return { op, digits: Number(param) || 0 };
    case "default":
      return { op, value: scalarOf(param) };
    case "join":
      return { op, separator: param || "," };
    case "pick":
      return { op, field: param };
    default:
      return { op };
  }
}

const transformText = (t: Transform) => {
  const param =
    "by" in t
      ? t.by
      : "digits" in t
        ? t.digits
        : "value" in t
          ? t.value
          : "separator" in t
            ? `"${t.separator}"`
            : "field" in t
              ? t.field
              : "";
  return `${TRANSFORMS[t.op].label}${param === "" ? "" : ` ${param}`}`;
};

function ConditionEditor({
  label,
  c,
  onChange,
  disabled,
}: {
  label: string;
  c: Condition | undefined;
  onChange: (c: Condition | undefined) => void;
  disabled: boolean;
}) {
  const op = c?.op ?? "always";
  const set = (path: string, next: string, text: string) => {
    if (next === "always") return onChange(undefined);
    const o = next as Condition["op"];
    onChange(
      o === "equals"
        ? { path, op: o, value: scalarOf(text) }
        : o === "in"
          ? {
              path,
              op: o,
              values: text
                .split(",")
                .map((x) => scalarOf(x.trim()))
                .filter((x) => x !== ""),
            }
          : { path, op: o },
    );
  };
  const text = c?.op === "equals" ? textOf(c.value) : c?.op === "in" ? c.values.join(", ") : "";
  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr]">
      <Input
        aria-label={`${label}: event field`}
        placeholder="properties.plan"
        disabled={disabled || !c}
        value={c?.path ?? ""}
        onChange={(e) => c && set(e.target.value, op, text)}
        className="font-mono text-[13px]"
      />
      <Select value={op} disabled={disabled} onValueChange={(v) => set(c?.path ?? "properties.", v, text)}>
        <SelectTrigger aria-label={`${label}: test`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="always">Always</SelectItem>
          {Object.entries(OPS).map(([k, v]) => (
            <SelectItem key={k} value={k}>
              {v}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {(op === "equals" || op === "in") && (
        <Input
          aria-label={`${label}: value`}
          placeholder={op === "in" ? "pro, team" : "pro"}
          disabled={disabled}
          value={text}
          onChange={(e) => set(c!.path, op, e.target.value)}
        />
      )}
    </div>
  );
}

// D21: the closed override shape, per event. Saved into the draft, checked on save (B138).
export function Overrides({
  event,
  rule,
  edit,
  save,
}: {
  event: string;
  rule: Rule;
  edit: boolean;
  save: (r: Rule) => void;
}) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<Condition | undefined>(rule.when);
  const [fields, setFields] = useState<FieldRule[]>(rule.fields ?? []);
  const [pick, setPick] = useState<Record<number, { op: Transform["op"]; param: string }>>({});
  const count = (rule.fields?.length ?? 0) + (rule.when ? 1 : 0);
  const change = (i: number, fn: (f: FieldRule) => FieldRule) =>
    setFields((fs) => fs.map((f, j) => (j === i ? fn(f) : f)));
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setWhen(rule.when);
          setFields(rule.fields ?? []);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Overrides for ${event}`}>
          {count ? `Overrides (${count})` : "Overrides"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Overrides for {event}</DialogTitle>
          <DialogDescription>
            Change what the default mapping sends. Field rules shape the server payload, before personal fields are
            hashed. Preview shows the result before you publish.
          </DialogDescription>
        </DialogHeader>
        <section className="grid gap-2">
          <h3 className="font-medium">Send only when</h3>
          <ConditionEditor label="Send only when" c={when} onChange={setWhen} disabled={!edit} />
        </section>
        <section className="grid gap-4">
          <h3 className="font-medium">Field rules</h3>
          {fields.length === 0 && (
            <p className="text-sm text-muted-foreground">None. The module&apos;s default mapping is sent as it is.</p>
          )}
          {fields.map((f, i) => (
            <fieldset key={i} className="grid gap-2 rounded-md border p-3" aria-label={`Field rule ${i + 1}`}>
              <div className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr]">
                <Input
                  aria-label={`Rule ${i + 1}: vendor field`}
                  placeholder="custom_data.value"
                  disabled={!edit}
                  value={f.to}
                  onChange={(e) => change(i, (x) => ({ ...x, to: e.target.value }))}
                  className="font-mono text-[13px]"
                />
                <Select
                  value={f.from !== undefined ? "from" : "value"}
                  disabled={!edit}
                  onValueChange={(v) =>
                    change(i, ({ from: _f, value: _v, ...x }) =>
                      v === "from" ? { ...x, from: "properties." } : { ...x, value: "" },
                    )
                  }
                >
                  <SelectTrigger aria-label={`Rule ${i + 1}: source`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="from">from field</SelectItem>
                    <SelectItem value="value">set to</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  aria-label={`Rule ${i + 1}: ${f.from !== undefined ? "event field" : "value"}`}
                  placeholder={f.from !== undefined ? "properties.total" : "EUR"}
                  disabled={!edit}
                  value={f.from ?? textOf(f.value)}
                  onChange={(e) =>
                    change(i, (x) =>
                      x.from !== undefined ? { ...x, from: e.target.value } : { ...x, value: scalarOf(e.target.value) },
                    )
                  }
                  className="font-mono text-[13px]"
                />
              </div>
              <ul className="flex flex-wrap gap-2 text-sm">
                {(f.transforms ?? []).map((t, j) => (
                  <li key={j} className="flex items-center gap-1 rounded bg-muted px-2 py-0.5">
                    {transformText(t)}
                    {edit && (
                      <button
                        type="button"
                        className="text-muted-foreground"
                        aria-label={`Remove ${transformText(t)}`}
                        onClick={() =>
                          change(i, (x) => ({ ...x, transforms: x.transforms!.filter((_, k) => k !== j) }))
                        }
                      >
                        ×
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {edit && (
                <div className="flex flex-wrap gap-2">
                  <Select
                    value={pick[i]?.op ?? ""}
                    onValueChange={(v) => setPick((p) => ({ ...p, [i]: { op: v as Transform["op"], param: "" } }))}
                  >
                    <SelectTrigger size="sm" className="w-56" aria-label={`Rule ${i + 1}: transform`}>
                      <SelectValue placeholder="Add a transform" />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(TRANSFORMS).map(([k, t]) => (
                        <SelectItem key={k} value={k}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {pick[i] && TRANSFORMS[pick[i].op].param && (
                    <Input
                      aria-label={`Rule ${i + 1}: transform value`}
                      className="h-8 w-28"
                      value={pick[i].param}
                      onChange={(e) => setPick((p) => ({ ...p, [i]: { ...p[i]!, param: e.target.value } }))}
                    />
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!pick[i]}
                    onClick={() => {
                      const p = pick[i]!;
                      change(i, (x) => ({ ...x, transforms: [...(x.transforms ?? []), transformOf(p.op, p.param)] }));
                      setPick(({ [i]: _, ...rest }) => rest);
                    }}
                  >
                    Add
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="ml-auto"
                    onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}
                  >
                    Remove rule
                  </Button>
                </div>
              )}
              <ConditionEditor
                label={`Rule ${i + 1}: only when`}
                c={f.when}
                disabled={!edit}
                onChange={(c) => change(i, ({ when: _w, ...x }) => (c ? { ...x, when: c } : x))}
              />
            </fieldset>
          ))}
          {edit && (
            <Button
              type="button"
              variant="outline"
              className="justify-self-start"
              onClick={() => setFields((fs) => [...fs, { to: "", from: "properties." }])}
            >
              Add field rule
            </Button>
          )}
        </section>
        {edit && (
          <DialogFooter>
            <Button
              onClick={() => {
                const { when: _w, fields: _f, ...rest } = rule;
                save({ ...rest, ...(when && { when }), ...(fields.length && { fields }) });
                setOpen(false);
              }}
            >
              Save to draft
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
