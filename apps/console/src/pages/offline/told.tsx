import { type LucideIcon, Phone, Store, Tag } from "lucide-react";
import type { ReactNode } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { count } from "@/lib/format";
import { useMoney } from "@/lib/money";
import { useDraft, useWorkspace } from "@/lib/workspace";

export type Place = "store" | "phone" | "other";

export type Preview = {
  // A date that reads two ways.
  ask: string | null;
  total: number;
  blocked: number;
  value: number;
  currency: string | null;
  unrated: string[];
  from: string | null;
  to: string | null;
  match: { known: number; clicked: number; clicks: Record<string, number> };
  tools: { destination: string; title: string; going: number; tooOld: number; needs: string[] }[];
  rows: { line: number; event: Record<string, any> | null; issues: { column?: string; message: string }[] }[];
};

export type Done = { imported: number; skipped: number };

const PLACES: { id: Place; label: string; icon: LucideIcon }[] = [
  { id: "store", label: "In a store", icon: Store },
  { id: "phone", label: "By phone", icon: Phone },
  { id: "other", label: "Somewhere else", icon: Tag },
];

export const PLACE: Record<string, string> = { store: "in a store", phone: "by phone", other: "elsewhere" };

export const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric" });

export type Yes = "agreed" | "column" | "own";

// Whether these people may be told of to ad tools. It is a person's own say, so nothing is picked for them.
export function Permission({
  value,
  onChange,
  columns,
  column,
  onColumn,
}: {
  value: Yes | undefined;
  onChange: (v: Yes) => void;
  columns?: string[];
  column?: string | undefined;
  onColumn?: (c: string) => void;
}) {
  return (
    <Field>
      <FieldLabel id="may">May your ad tools learn of {columns ? "these people" : "this person"}?</FieldLabel>
      <RadioGroup aria-labelledby="may" value={value ?? ""} onValueChange={(v) => onChange(v as Yes)} className="gap-3">
        <div className="flex items-start gap-2.5">
          <RadioGroupItem value="agreed" id="may-agreed" className="mt-0.5" />
          <Label htmlFor="may-agreed" className="font-normal">
            Yes, {columns ? "they all" : "they"} agreed to marketing
          </Label>
        </div>
        {columns && (
          <div className="flex flex-wrap items-center gap-2.5">
            <RadioGroupItem value="column" id="may-column" />
            <Label htmlFor="may-column" className="font-normal">
              A column says yes or no
            </Label>
            {value === "column" && (
              <Select value={column ?? ""} onValueChange={(c) => onColumn?.(c)}>
                <SelectTrigger size="sm" aria-label="Column with yes or no" className="w-44">
                  <SelectValue placeholder="Which one" />
                </SelectTrigger>
                <SelectContent>
                  {columns.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
        <div className="flex items-start gap-2.5">
          <RadioGroupItem value="own" id="may-own" className="mt-0.5" />
          <Label htmlFor="may-own" className="grid gap-0.5 font-normal">
            No, or I haven&apos;t asked
            <span className="text-muted-foreground">They count in your own numbers and go to no ad tool.</span>
          </Label>
        </div>
      </RadioGroup>
    </Field>
  );
}

// The purposes ad tools here ask for, else marketing.
export function usePurposes() {
  const d = useDraft().data?.config.destinations ?? {};
  const asked = [...new Set(Object.values(d).flatMap((x) => x.purposes))].filter((p) => p !== "analytics");
  return asked.length ? asked : ["marketing"];
}

export const basisOf = (yes: Yes, purposes: string[]) =>
  yes === "agreed"
    ? { basis: { kind: "consent_elsewhere", purposes: [...new Set(["analytics", ...purposes])] } }
    : yes === "own"
      ? { basis: { kind: "legitimate_interest", purposes: ["analytics"] } }
      : {};

export function Where({ value, onChange }: { value: Place | undefined; onChange: (p: Place) => void }) {
  return (
    <Field>
      <FieldLabel id="where">Where did it happen?</FieldLabel>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={2}
        value={value ?? ""}
        onValueChange={(v) => v && onChange(v as Place)}
        aria-labelledby="where"
        className="flex w-full flex-wrap"
      >
        {PLACES.map((p) => (
          <ToggleGroupItem
            key={p.id}
            value={p.id}
            className="px-4 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          >
            <p.icon aria-hidden /> {p.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}

export function useUsual() {
  const { ws } = useWorkspace();
  return { event: ws.kind === "leads" ? "Deal Won" : "Order Completed", currency: useMoney().data?.currency ?? "USD" };
}

export function Found({ n, of, title, text }: { n: number; of: number; title: string; text: ReactNode }) {
  return (
    <li className="rounded-lg border bg-card p-4">
      <p>
        <span className="font-display text-2xl leading-none font-semibold tabular-nums">{count(n)}</span>{" "}
        <span className="text-muted-foreground">of {count(of)}</span> {title}
      </p>
      <span aria-hidden className="mt-3 block h-2 overflow-hidden rounded-full bg-secondary">
        <span
          className="block h-full rounded-full bg-flow transition-[width] duration-500 ease-out"
          style={{ width: `${(n / of) * 100}%` }}
        />
      </span>
      <p className="mt-2 text-sm text-muted-foreground">{text}</p>
    </li>
  );
}

export const quoted = (v: string) => `"${v.replaceAll('"', '""')}"`;
