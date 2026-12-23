import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function Period({
  value,
  onChange,
}: {
  value: { from: string; to: string };
  onChange: (p: { from: string; to: string }) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-4">
      <Field>
        <FieldLabel htmlFor="from">First day</FieldLabel>
        <Input
          id="from"
          type="date"
          value={value.from}
          onChange={(e) => onChange({ ...value, from: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="to">Last day</FieldLabel>
        <Input
          id="to"
          type="date"
          value={value.to}
          min={value.from}
          onChange={(e) => onChange({ ...value, to: e.target.value })}
        />
      </Field>
    </div>
  );
}
