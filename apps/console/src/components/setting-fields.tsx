import { useState } from "react";
import { EventPicker } from "@/components/event-picker";
import { TextField } from "@/components/text-field";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { JsonSchema } from "@/lib/api";

// signingSecret reads as "Signing secret".
export const words = (key: string) =>
  key
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .replace(/ (.)/g, (m) => m.toLowerCase())
    .replace(/^Api\b/, "API");

// A connector's settings from its JSON Schema: text, a choice, a yes or no, or "key: value" lines.
export function readSettings(schema: JsonSchema, f: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    if (p.type === "boolean") out[k] = f.get(k) === "on";
    else if (p.type === "object") {
      out[k] = Object.fromEntries(
        String(f.get(k) ?? "")
          .split("\n")
          .map((l) => l.split(/:(.*)/s).map((x) => x.trim()))
          .filter(([a, b]) => a && b),
      );
    } else {
      const v = String(f.get(k) ?? "").trim();
      if (v) out[k] = v;
    }
  }
  return out;
}

export function SettingFields({ schema, current = {} }: { schema: JsonSchema; current?: Record<string, unknown> }) {
  const required = new Set(schema.required ?? []);
  return (
    <>
      {Object.entries(schema.properties ?? {}).map(([k, p]) => {
        const label = p.title ?? words(k);
        const value = current[k] ?? p.default;
        if (p.pick === "event")
          return (
            <EventField
              key={k}
              label={label}
              name={k}
              initial={String(value ?? "")}
              {...(p.description ? { hint: p.description } : {})}
            />
          );
        if (p.pick === "colour")
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Input
                id={`s-${k}`}
                name={k}
                type="color"
                defaultValue={String(value ?? "#000000")}
                className="w-20! cursor-pointer p-1"
              />
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        if (p.lines)
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Textarea id={`s-${k}`} name={k} rows={6} defaultValue={String(value ?? "")} />
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        if (p.type === "boolean")
          return (
            <Field key={k} orientation="horizontal">
              <Checkbox id={`s-${k}`} name={k} defaultChecked={value === true} />
              <FieldLabel htmlFor={`s-${k}`} className="font-normal">
                {label}
              </FieldLabel>
            </Field>
          );
        if (p.enum)
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Select name={k} defaultValue={String(value ?? p.enum[0] ?? "")}>
                <SelectTrigger id={`s-${k}`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {p.enum.map((o) => (
                    <SelectItem key={String(o)} value={String(o)}>
                      {String(o)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        if (p.type === "object")
          return (
            <Field key={k}>
              <FieldLabel htmlFor={`s-${k}`}>{label}</FieldLabel>
              <Textarea
                id={`s-${k}`}
                name={k}
                rows={2}
                className="font-mono text-[13px]"
                defaultValue={Object.entries((value as Record<string, string>) ?? {})
                  .map(([a, b]) => `${a}: ${b}`)
                  .join("\n")}
              />
              {p.description && <FieldDescription>{p.description}</FieldDescription>}
            </Field>
          );
        return (
          <TextField
            key={k}
            label={label}
            name={k}
            required={required.has(k)}
            defaultValue={value === undefined ? "" : String(value)}
            {...(p.description ? { hint: p.description } : {})}
          />
        );
      })}
    </>
  );
}

// An event is picked, never typed. The hidden field is what the form reads.
function EventField({ label, name, initial, hint }: { label: string; name: string; initial: string; hint?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <input type="hidden" name={name} value={value} />
      <EventPicker value={value} onChange={setValue} label={label} className="w-full" />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}
