import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

// A labelled text input with an optional hint.
export function TextField({ label, name, hint, ...input }: { label: string; name: string; hint?: string } & React.ComponentProps<typeof Input>) {
  return (
    <Field>
      <FieldLabel htmlFor={`f-${name}`}>{label}</FieldLabel>
      <Input id={`f-${name}`} name={name} {...input} />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}
