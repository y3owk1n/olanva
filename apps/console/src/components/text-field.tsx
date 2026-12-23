import { useId } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

// A labelled text input with an optional hint.
export function TextField({
  label,
  name,
  hint,
  ...input
}: { label: string; name: string; hint?: string } & React.ComponentProps<typeof Input>) {
  // Its own, as a dialog and the page behind it can both ask for a name.
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input id={id} name={name} {...input} />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}
